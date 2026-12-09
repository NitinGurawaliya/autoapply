// Phase B (docs/payments/TDD.md 4.3, 4.4, 7): the webhook, the checkout and the return against a stand-in Dodo, through
// every failure the design names: repeats, out of order, unknown user, Dodo down then back, Dodo refusing, a failed
// payment, on hold, renewal, cancel at period end, a forged return. Temporary users; the real database.
// npx tsx scripts/billing-webhook-test.ts
import { randomBytes } from "node:crypto";
import { db } from "../src/lib/db";
import { deleteAccount } from "../src/modules/account";
import { finishCheckout, planOf, receiveBillingWebhook, reconcileStale, setDodoTransport, sign, startCheckout } from "../src/modules/billing";
import { BillingError } from "../src/modules/billing/checkout";
import { clearProductPrice } from "../src/modules/billing/dodo";
import { PRO_PRICE_INR } from "../src/modules/billing/price";

let failed = 0;
function ok(name: string, pass: boolean, detail = "") {
  if (!pass) failed += 1;
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const secret = `whsec_${randomBytes(24).toString("base64")}`;
process.env.DODO_PAYMENTS_WEBHOOK_KEY = secret;
process.env.DODO_PAYMENTS_API_KEY = "dodo_test_stub";
process.env.DODO_PRO_PRODUCT_ID = "pdt_stub";
const stamp = Date.now();
const day = 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();

// The stand-in Dodo: subscriptions, checkout sessions and payments as Dodo would answer for them now.
type Sub = { status: string; next: string | null; cancel?: boolean; metadata?: Record<string, unknown>; customer: string };
const subs = new Map<string, Sub>();
const sessions = new Map<string, { payment_id: string | null; payment_status: string | null }>();
const payments = new Map<string, { status: string; subscription_id: string | null; error_code?: string }>();
let failNext = 0;
let productPrice = PRO_PRICE_INR * 100;
let created = 0;
let lastCheckoutBody: Record<string, unknown> | null = null;

setDodoTransport(async (method, path, body) => {
  if (failNext > 0) {
    failNext -= 1;
    return { status: 503, json: { code: "unavailable" } };
  }
  const [route] = path.split("?");
  if (method === "POST" && route === "/checkouts") {
    created += 1;
    lastCheckoutBody = body as Record<string, unknown>;
    const id = `cks_stub_${stamp}_${created}`;
    sessions.set(id, { payment_id: null, payment_status: null });
    return { status: 200, json: { session_id: id, checkout_url: `https://test.checkout.dodopayments.com/session/${id}` } };
  }
  if (method === "GET" && route.startsWith("/products/")) return { status: 200, json: { price: { price: productPrice, currency: "INR" } } };
  let m = route.match(/^\/checkouts\/(.+)$/);
  if (m && method === "GET") {
    const s = sessions.get(m[1]);
    return s ? { status: 200, json: { id: m[1], ...s } } : { status: 404, json: { code: "NOT_FOUND" } };
  }
  m = route.match(/^\/payments\/(.+)$/);
  if (m) {
    const p = payments.get(m[1]);
    return p ? { status: 200, json: { payment_id: m[1], ...p } } : { status: 404, json: { code: "NOT_FOUND" } };
  }
  m = route.match(/^\/subscriptions\/(.+)$/);
  if (m) {
    const s = subs.get(m[1]);
    if (!s) return { status: 404, json: { code: "NOT_FOUND" } };
    if (method === "PATCH") {
      const b = body as { cancel_at_next_billing_date?: boolean; status?: string };
      if (b.cancel_at_next_billing_date !== undefined) s.cancel = b.cancel_at_next_billing_date;
      if (b.status) s.status = b.status;
      return { status: 200, json: {} };
    }
    return {
      status: 200,
      json: {
        subscription_id: m[1], status: s.status, product_id: "pdt_stub", customer: { customer_id: s.customer, email: "someone@example.com", name: "Someone" },
        metadata: s.metadata ?? {}, next_billing_date: s.next, previous_billing_date: iso(-day), cancel_at_next_billing_date: s.cancel ?? false,
        recurring_pre_tax_amount: 39900, currency: "INR", created_at: iso(-day),
      },
    };
  }
  return { status: 404, json: { code: "NO_ROUTE" } };
});

let n = 0;
async function deliver(type: string, data: Record<string, unknown>, opts: { id?: string; secretOverride?: string; ageSeconds?: number; raw?: string } = {}) {
  const id = opts.id ?? `msg_${stamp}_${(n += 1)}`;
  const body = opts.raw ?? JSON.stringify({ business_id: "bus_stub", type, timestamp: new Date().toISOString(), data: { payload_type: "Subscription", ...data } });
  const ts = String(Math.floor(Date.now() / 1000) - (opts.ageSeconds ?? 0));
  const headers = new Headers({ "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${sign(opts.secretOverride ?? secret, id, ts, body)}` });
  return { id, ...(await receiveBillingWebhook(body, headers)) };
}

async function person(tag: string) {
  const user = await db.user.create({ data: { email: `bill-${tag}-${stamp}@example.com`, name: "Bill Test" } });
  await db.profile.create({ data: { userId: user.id, isTest: true, resumeKey: "x", resumeText: "x", fullName: "Bill", email: user.email, currentTitle: "Engineer", yearsExperience: 1, skills: [], experience: [], education: [], rawJson: {} } });
  return user;
}

async function main() {
  const users: string[] = [];
  const subIds: string[] = [];
  try {
    const u = await person("a");
    users.push(u.id);

    // The price on screen must be Dodo's: a product changed in the dashboard alone refuses checkout, before any session.
    productPrice = PRO_PRICE_INR * 100 + 100;
    const mismatch = await startCheckout(u.id, "http://localhost:3000").then(() => "opened", (error) => (error instanceof BillingError ? error.code : "error"));
    ok("a Dodo price that differs from the one shown refuses checkout", mismatch === "price_mismatch" && created === 0, mismatch);
    productPrice = PRO_PRICE_INR * 100;
    clearProductPrice();

    // Checkout: one session for a double tap, Pro refused a second, Dodo down said plainly.
    const first = await startCheckout(u.id, "http://localhost:3000");
    const second = await startCheckout(u.id, "http://localhost:3000");
    ok("checkout opens a Dodo session with INR, IN and our metadata", first.url.includes("cks_stub") && !first.reused && (lastCheckoutBody as { billing_currency?: string } | null)?.billing_currency === "INR" && JSON.stringify(lastCheckoutBody).includes(u.id));
    ok("a second tap within 30 minutes reuses it (one session)", second.reused && second.url === first.url && created === 1);
    const attempt = await db.checkoutAttempt.findFirstOrThrow({ where: { userId: u.id } });
    ok("the attempt is stored open", attempt.status === "open");

    // The return before paying: closed, still Free, nothing granted.
    ok("return without paying: closed, Free", (await finishCheckout(u.id, attempt.id)) === "closed" && (await planOf(u.id)).plan === "free");

    // A forged return: someone else's subscription id on the URL grants nothing.
    const other = `sub_other_${stamp}`;
    subs.set(other, { status: "active", next: iso(30 * day), customer: `cus_other_${stamp}`, metadata: { attemptId: "someone-else" } });
    ok("a forged subscription_id on the return URL grants nothing", (await finishCheckout(u.id, attempt.id, other)) === "closed" && (await planOf(u.id)).plan === "free" && (await db.subscription.count({ where: { id: other } })) === 0);

    // A declined first payment: payment.failed marks the attempt; still Free.
    const failedPay = `pay_fail_${stamp}`;
    payments.set(failedPay, { status: "failed", subscription_id: null, error_code: "GENERIC_DECLINE" });
    sessions.set(attempt.sessionId, { payment_id: failedPay, payment_status: "failed" });
    const pf = await deliver("payment.failed", { payload_type: "Payment", payment_id: failedPay, error_code: "GENERIC_DECLINE", metadata: { userId: u.id, attemptId: attempt.id }, customer: { email: "someone@example.com" } });
    const afterFail = await db.checkoutAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
    ok("payment.failed: 200, the attempt is failed with Dodo's code, still Free", pf.status === 200 && afterFail.status === "failed" && afterFail.error === "GENERIC_DECLINE" && (await planOf(u.id)).plan === "free");
    ok("the return after a decline says failed", (await finishCheckout(u.id, attempt.id)) === "failed");
    const stored = await db.billingEvent.findUniqueOrThrow({ where: { id: pf.id } });
    ok("the stored event keeps no customer data", !JSON.stringify(stored.data).includes("someone@example.com"));

    // A new checkout after a failure opens a new session; then paid.
    const retry = await startCheckout(u.id, "http://localhost:3000");
    ok("after a failed attempt a new checkout opens", !retry.reused && created === 2);
    const attempt2 = await db.checkoutAttempt.findFirstOrThrow({ where: { userId: u.id, status: "open" } });
    const subA = `sub_a_${stamp}`;
    subIds.push(subA);
    subs.set(subA, { status: "active", next: iso(30 * day), customer: `cus_a_${stamp}`, metadata: { userId: u.id, attemptId: attempt2.id } });

    // Bad signature, stale timestamp: 401, nothing stored, nothing granted.
    const bad = await deliver("subscription.active", { subscription_id: subA, metadata: { userId: u.id } }, { secretOverride: `whsec_${randomBytes(24).toString("base64")}` });
    const stale = await deliver("subscription.active", { subscription_id: subA, metadata: { userId: u.id } }, { ageSeconds: 600 });
    ok("a bad signature: 401, nothing stored", bad.status === 401 && (await db.billingEvent.count({ where: { id: bad.id } })) === 0);
    ok("a replay 10 minutes old: 401, nothing stored", stale.status === 401 && (await db.billingEvent.count({ where: { id: stale.id } })) === 0);
    ok("still Free after both", (await planOf(u.id)).plan === "free");

    // Dodo down while the real event comes: 500 (Dodo retries), stored unprocessed; the retry then succeeds.
    failNext = 2;
    const down = await deliver("subscription.active", { subscription_id: subA, metadata: { userId: u.id, attemptId: attempt2.id } });
    const downRow = await db.billingEvent.findUniqueOrThrow({ where: { id: down.id } });
    ok("Dodo down: 500, the event kept unprocessed", down.status === 500 && downRow.processedAt === null && Boolean(downRow.error));
    const again = await deliver("subscription.active", { subscription_id: subA, metadata: { userId: u.id, attemptId: attempt2.id } }, { id: down.id });
    const againRow = await db.billingEvent.findUniqueOrThrow({ where: { id: down.id } });
    ok("Dodo's retry of it: 200, processed, attempts 2", again.status === 200 && againRow.processedAt !== null && againRow.attempts === 2 && againRow.userId === u.id);
    ok("the user is Pro and the attempt is paid", (await planOf(u.id)).plan === "pro" && (await db.checkoutAttempt.findUniqueOrThrow({ where: { id: attempt2.id } })).status === "paid");
    ok("the customer id is kept on the user", (await db.user.findUniqueOrThrow({ where: { id: u.id } })).billingCustomerId === `cus_a_${stamp}`);

    // A repeat delivery of a processed event: 200, a no-op.
    const dup = await deliver("subscription.active", { subscription_id: subA }, { id: down.id });
    ok("a repeat delivery: 200 duplicate, attempts 3", dup.status === 200 && dup.result === "duplicate" && (await db.billingEvent.findUniqueOrThrow({ where: { id: down.id } })).attempts === 3);

    // Checkout again while Pro: refused.
    let refused = "";
    try {
      await startCheckout(u.id, "http://localhost:3000");
    } catch (error) {
      refused = error instanceof BillingError ? error.code : "other";
    }
    ok("checkout while Pro is refused (already_pro)", refused === "already_pro");

    // Renewal: paidThrough moves.
    const renewedTo = iso(60 * day);
    subs.get(subA)!.next = renewedTo;
    await deliver("subscription.renewed", { subscription_id: subA });
    const renewed = await db.subscription.findUniqueOrThrow({ where: { id: subA } });
    ok("renewed: paidThrough moves to the next month", renewed.paidThrough?.toISOString() === new Date(renewedTo).toISOString());

    // Cancel at period end: still Pro until then.
    subs.get(subA)!.cancel = true;
    await deliver("subscription.updated", { subscription_id: subA });
    const plan1 = await planOf(u.id);
    ok("cancel at period end: still Pro, flagged", plan1.plan === "pro" && plan1.subscription?.cancelAtPeriodEnd === true);

    // Out of order: Dodo now says cancelled (paid month still running); a late "active" event changes nothing.
    subs.get(subA)!.status = "cancelled";
    await deliver("subscription.cancelled", { subscription_id: subA });
    await deliver("subscription.active", { subscription_id: subA, status: "active" });
    const ooo = await db.subscription.findUniqueOrThrow({ where: { id: subA } });
    ok("a late 'active' after 'cancelled' does not revive it", ooo.status === "cancelled");
    ok("cancelled with the paid month running: still Pro until then", (await planOf(u.id)).plan === "pro");

    // Paid month over: Free.
    subs.get(subA)!.next = iso(-1000);
    await deliver("subscription.expired", { subscription_id: subA });
    ok("cancelled and the paid month over: Free", (await planOf(u.id)).plan === "free");

    // A second user: on hold after a failed renewal, then failed creation, unknown user, Dodo refusing.
    const v = await person("b");
    users.push(v.id);
    const subB = `sub_b_${stamp}`;
    subIds.push(subB);
    subs.set(subB, { status: "active", next: iso(30 * day), customer: `cus_b_${stamp}`, metadata: { userId: v.id } });
    await deliver("subscription.active", { subscription_id: subB, metadata: { userId: v.id } });
    ok("user B Pro", (await planOf(v.id)).plan === "pro");
    subs.get(subB)!.status = "on_hold";
    subs.get(subB)!.next = iso(-day);
    await deliver("payment.failed", { payload_type: "Payment", payment_id: `pay_b_${stamp}`, subscription_id: subB });
    ok("a failed renewal (payment.failed → on_hold): Free", (await planOf(v.id)).plan === "free" && (await db.subscription.findUniqueOrThrow({ where: { id: subB } })).status === "on_hold");
    subs.get(subB)!.status = "active";
    subs.get(subB)!.next = iso(30 * day);
    await deliver("subscription.active", { subscription_id: subB });
    ok("payment method updated, back to active: Pro", (await planOf(v.id)).plan === "pro");

    const subF = `sub_f_${stamp}`;
    subIds.push(subF);
    subs.set(subF, { status: "failed", next: iso(30 * day), customer: `cus_b_${stamp}`, metadata: { userId: v.id } });
    await deliver("subscription.failed", { subscription_id: subF });
    ok("subscription.failed is stored and never grants (B stays Pro from its active one)", (await db.subscription.findUniqueOrThrow({ where: { id: subF } })).status === "failed" && (await planOf(v.id)).plan === "pro");

    const subX = `sub_x_${stamp}`;
    subs.set(subX, { status: "active", next: iso(30 * day), customer: `cus_nobody_${stamp}` });
    const unknown = await deliver("subscription.active", { subscription_id: subX });
    const unknownRow = await db.billingEvent.findUniqueOrThrow({ where: { id: unknown.id } });
    ok("a subscription for nobody we know: 200, stored as unknown_user, no row", unknown.status === 200 && unknownRow.error === "unknown_user" && unknownRow.processedAt !== null && (await db.subscription.count({ where: { id: subX } })) === 0);

    const example = await deliver("subscription.active", { subscription_id: "sub_made_up_by_send_example" });
    ok("Dodo refuses (404, a dashboard example): 200, not retried", example.status === 200 && example.result === "dodo_refused");

    const other2 = await deliver("license_key.created", { payload_type: "LicenseKey" });
    ok("an event we don't use: 200, stored", other2.status === 200 && (await db.billingEvent.count({ where: { id: other2.id } })) === 1);

    const unreadable = await deliver("x", {}, { raw: "not json" });
    ok("a signed but unreadable body: 200, kept, not retried", unreadable.status === 200 && unreadable.result === "unreadable");

    // Two events for one subscription at once: one consistent row.
    subs.get(subB)!.next = iso(90 * day);
    const both = await Promise.all([deliver("subscription.renewed", { subscription_id: subB }), deliver("subscription.updated", { subscription_id: subB })]);
    const rowB = await db.subscription.findUniqueOrThrow({ where: { id: subB } });
    ok("two events at once: both 200, one consistent row", both.every((r) => r.status === 200) && rowB.paidThrough?.toISOString() === new Date(subs.get(subB)!.next!).toISOString());

    // The reconcile heals a missed webhook: Dodo says on_hold, no event came.
    subs.get(subB)!.status = "on_hold";
    subs.get(subB)!.next = iso(-day);
    await db.subscription.update({ where: { id: subB }, data: { paidThrough: new Date(Date.now() - day) } });
    const rec = await reconcileStale();
    ok("reconcile reads Dodo for a row whose month passed and heals it", rec.synced >= 1 && (await db.subscription.findUniqueOrThrow({ where: { id: subB } })).status === "on_hold" && (await planOf(v.id)).plan === "free");

    // A pending (UPI mandate confirming) subscription blocks a second checkout.
    const w = await person("c");
    users.push(w.id);
    const subP = `sub_p_${stamp}`;
    subIds.push(subP);
    subs.set(subP, { status: "pending", next: iso(30 * day), customer: `cus_c_${stamp}`, metadata: { userId: w.id } });
    await deliver("subscription.updated", { subscription_id: subP });
    let pendingCode = "";
    try {
      await startCheckout(w.id, "http://localhost:3000");
    } catch (error) {
      pendingCode = error instanceof BillingError ? error.code : "other";
    }
    ok("a subscription still confirming blocks a second checkout (payment_pending)", pendingCode === "payment_pending");

    // Dodo down at checkout: provider_unavailable, nothing stored.
    const z = await person("d");
    users.push(z.id);
    failNext = 1;
    let downCode = "";
    try {
      await startCheckout(z.id, "http://localhost:3000");
    } catch (error) {
      downCode = error instanceof BillingError ? error.code : "other";
    }
    failNext = 0;
    ok("Dodo down at checkout: provider_unavailable, no attempt stored", downCode === "provider_unavailable" && (await db.checkoutAttempt.count({ where: { userId: z.id } })) === 0);

    // Account deletion cancels a renewing subscription at Dodo first.
    subs.get(subB)!.status = "active";
    await deliver("subscription.active", { subscription_id: subB });
    await deleteAccount(v.id);
    users.splice(users.indexOf(v.id), 1);
    ok("account deletion cancels the renewing subscription at Dodo", subs.get(subB)!.status === "cancelled" && (await db.subscription.count({ where: { id: subB } })) === 0);
  } finally {
    for (const id of users) await deleteAccount(id).catch((e) => console.log("cleanup", (e as Error).message));
    await db.billingEvent.deleteMany({ where: { id: { startsWith: `msg_${stamp}_` } } });
    setDodoTransport(null);
  }
  console.log(failed === 0 ? "PASS billing-webhook-test" : `FAIL billing-webhook-test (${failed})`);
  await db.$disconnect();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error(error);
  await db.$disconnect();
  process.exit(1);
});
