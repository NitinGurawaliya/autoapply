import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { realEmail } from "@/lib/placeholder-email";
import { billingConfigured, createCheckout, DodoError, getCheckout, getPayment, getSubscription, proProductPrice } from "./dodo";
import { PRO_PRICE_INR } from "./price";
import { planOf } from "./entitlement";
import { syncSubscription } from "./sync";

/**
 * Phase B (docs/payments/TDD.md 4.3): opening Dodo's hosted checkout, and the return from it. The return never trusts
 * its query string: it asks Dodo about the session (and the payment, and the subscription) and syncs what Dodo says, so
 * a user comes back Pro without waiting for the webhook, and a forged return URL grants nothing.
 */

export const REUSE_MS = 30 * 60 * 1000;
const PENDING_BLOCK_MS = 60 * 60 * 1000;

export class BillingError extends Error {
  constructor(readonly code: "not_configured" | "already_pro" | "payment_pending" | "provider_unavailable" | "provider_refused" | "not_found" | "price_mismatch") {
    super(code);
    this.name = "BillingError";
  }
}

/** The price on screen must be what Dodo charges: a product changed in the dashboard without the env refuses checkout. */
async function checkPrice() {
  let price;
  try {
    price = await proProductPrice();
  } catch (error) {
    if (error instanceof DodoError) throw new BillingError(error.transient ? "provider_unavailable" : "provider_refused");
    throw error;
  }
  if (price.currency !== "INR" || price.amount !== PRO_PRICE_INR * 100) {
    console.warn(`billing: Dodo's product is ${price.currency} ${price.amount}, the app shows INR ${PRO_PRICE_INR * 100}: checkout refused`);
    throw new BillingError("price_mismatch");
  }
}

export async function startCheckout(userId: string, origin: string): Promise<{ url: string; reused: boolean }> {
  if (!billingConfigured()) throw new BillingError("not_configured");
  await checkPrice();
  // One checkout at a time per person: a double tap, or two tabs, open one session. The lock is held across Dodo's call
  // (10 s at most), on its own transaction.
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`billing-checkout:${userId}`}))`;
      const { plan } = await planOf(userId);
      if (plan === "pro") throw new BillingError("already_pro");
      // A UPI mandate or card still being confirmed: a second checkout could charge twice.
      const pending = await tx.subscription.findFirst({ where: { userId, status: "pending", createdAt: { gte: new Date(Date.now() - PENDING_BLOCK_MS) } } });
      if (pending) throw new BillingError("payment_pending");
      const open = await tx.checkoutAttempt.findFirst({ where: { userId, status: "open", createdAt: { gte: new Date(Date.now() - REUSE_MS) } }, orderBy: { createdAt: "desc" } });
      if (open) return { url: open.url, reused: true };

      const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true, name: true, billingCustomerId: true } });
      if (!user) throw new BillingError("not_found");
      const email = realEmail(user.email);
      // A phone-made user's placeholder email is never sent: they type an email in Dodo's checkout.
      // Dodo's checkout refuses a name with digits or symbols ("Full name cannot contain numbers", seen 9 Dec), which
      // would stop the user at Pay: only letters, spaces, dots, apostrophes and hyphens are sent, or no name at all.
      const name = (user.name ?? "").replace(/[^\p{L}\s.'-]/gu, "").replace(/\s+/g, " ").trim();
      const customer = user.billingCustomerId ? { customer_id: user.billingCustomerId } : email ? { email, ...(name ? { name } : {}) } : null;
      const attemptId = randomUUID();
      let session;
      try {
        session = await createCheckout({ attemptId, userId, customer, returnUrl: `${origin}/api/billing/return?attempt=${attemptId}` });
      } catch (error) {
        if (error instanceof DodoError) throw new BillingError(error.transient ? "provider_unavailable" : "provider_refused");
        throw error;
      }
      await tx.checkoutAttempt.create({ data: { id: attemptId, userId, sessionId: session.session_id, url: session.checkout_url } });
      return { url: session.checkout_url, reused: false };
    },
    { maxWait: 15_000, timeout: 30_000 },
  );
}

export type ReturnState = "active" | "pending" | "failed" | "closed";

const FAILED_PAYMENT = new Set(["failed", "cancelled"]);
const WAITING_PAYMENT = new Set(["processing", "requires_customer_action", "requires_merchant_action", "requires_payment_method", "requires_confirmation", "requires_capture"]);

/**
 * What came of a checkout, from Dodo. `hintSubscriptionId` is the subscription_id Dodo put on the return URL: used only
 * when Dodo's own subscription carries this attempt's id in its metadata.
 */
export async function finishCheckout(userId: string, attemptId: string, hintSubscriptionId?: string | null): Promise<ReturnState> {
  const attempt = await db.checkoutAttempt.findFirst({ where: { id: attemptId, userId } });
  if (!attempt) throw new BillingError("not_found");
  if ((await planOf(userId)).plan === "pro") {
    if (attempt.status !== "paid") await db.checkoutAttempt.update({ where: { id: attempt.id }, data: { status: "paid", error: null } });
    return "active";
  }

  let paymentStatus: string | null = null;
  let subscriptionId: string | null = null;
  try {
    const session = await getCheckout(attempt.sessionId);
    paymentStatus = session.payment_status ?? null;
    if (session.payment_id) {
      const payment = await getPayment(session.payment_id);
      paymentStatus = payment.status ?? paymentStatus;
      subscriptionId = payment.subscription_id ?? null;
      if (payment.error_code && FAILED_PAYMENT.has(paymentStatus ?? "")) await db.checkoutAttempt.update({ where: { id: attempt.id }, data: { error: payment.error_code } });
    }
    if (!subscriptionId && hintSubscriptionId) {
      const sub = await getSubscription(hintSubscriptionId);
      if (sub.metadata?.attemptId === attempt.id) {
        subscriptionId = sub.subscription_id;
        await syncSubscription(subscriptionId, { hintUserId: userId, fetched: sub });
      }
    } else if (subscriptionId) {
      await syncSubscription(subscriptionId, { hintUserId: userId });
    }
  } catch (error) {
    // Dodo not answering now: the webhook or the reconcile settles it; the page waits.
    if (error instanceof DodoError && error.transient) return "pending";
    throw error;
  }

  const { plan, subscription } = await planOf(userId);
  if (plan === "pro") {
    await db.checkoutAttempt.update({ where: { id: attempt.id }, data: { status: "paid", subscriptionId, error: null } });
    return "active";
  }
  if (subscription?.status === "failed" || FAILED_PAYMENT.has(paymentStatus ?? "")) {
    await db.checkoutAttempt.update({ where: { id: attempt.id }, data: { status: "failed", subscriptionId, error: attempt.error ?? paymentStatus } });
    return "failed";
  }
  if (subscription?.status === "pending" || WAITING_PAYMENT.has(paymentStatus ?? "")) return "pending";
  // Closed without paying: the attempt stays open, so "Get Pro" again reopens the same checkout for 30 minutes.
  return paymentStatus ? "pending" : "closed";
}
