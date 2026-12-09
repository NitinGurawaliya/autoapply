// Phase B (docs/payments/TDD.md 7, B4): the payment flow end to end in Dodo's test mode, on localhost behind a tunnel.
// Steps (each prints what it checked; the test card is paid by hand in Dodo's hosted checkout between them):
//   setup            a test user with a profile and a local session (token written to --token-file, never printed)
//   status           the user's plan, subscriptions, checkout attempts and webhook events, from our database
//   expect <state>   PASS when the plan / latest subscription status matches (pro | free | on_hold | cancelled | failed ...)
//   renew-fail       brings the next renewal forward 2 minutes (pay with the renewal-failure card first)
//   swipe <n>        right-swipes n mock jobs (queue held) and prints how many went and the refusal
//   cancel-all       cancels every Dodo subscription of the user, so test renewals stop
//   cleanup          cancel-all, then deletes the user, the mock jobs and the session
// npx tsx scripts/billing-e2e.ts <step> [--email e2e@example.com] [--token-file path]
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { db } from "../src/lib/db";
import { deleteAccount } from "../src/modules/account";
import { swipeRight } from "../src/modules/apply/lifecycle";
import { cancelAllForDeletion, planOf } from "../src/modules/billing";
import { patchSubscription } from "../src/modules/billing/dodo";

const args = process.argv.slice(2);
const step = args[0];
const flag = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const email = flag("email", "wingman-pro-e2e@example.com");
const hold = async () => "held";

async function user() {
  const found = await db.user.findUnique({ where: { email } });
  if (!found) throw new Error(`no user ${email}: run setup`);
  return found;
}

async function status() {
  const u = await user();
  const [plan, subs, attempts, events] = await Promise.all([
    planOf(u.id),
    db.subscription.findMany({ where: { userId: u.id }, orderBy: { createdAt: "asc" } }),
    db.checkoutAttempt.findMany({ where: { userId: u.id }, orderBy: { createdAt: "asc" } }),
    db.billingEvent.findMany({ where: { userId: u.id }, orderBy: { receivedAt: "asc" }, select: { type: true, attempts: true, processedAt: true, error: true, receivedAt: true } }),
  ]);
  console.log(`plan: ${plan.plan}${plan.until ? ` until ${plan.until.toISOString()}` : ""}`);
  for (const s of subs) console.log(`subscription ${s.id}: ${s.status} paidThrough=${s.paidThrough?.toISOString() ?? "-"} cancelAtPeriodEnd=${s.cancelAtPeriodEnd} activated=${s.activatedAt ? "yes" : "no"} ${s.amount} ${s.currency}`);
  for (const a of attempts) console.log(`attempt ${a.id.slice(0, 8)}: ${a.status}${a.error ? ` (${a.error})` : ""}`);
  for (const e of events) console.log(`event ${e.receivedAt.toISOString().slice(11, 19)} ${e.type} attempts=${e.attempts} ${e.processedAt ? "processed" : "UNPROCESSED"}${e.error ? ` error=${e.error}` : ""}`);
  return { plan, subs };
}

async function main() {
  if (step === "setup") {
    const u = (await db.user.findUnique({ where: { email } })) ?? (await db.user.create({ data: { email, name: "Pro E2E" } }));
    if (!(await db.profile.findUnique({ where: { userId: u.id } }))) {
      await db.profile.create({ data: { userId: u.id, isTest: true, resumeKey: "x", resumeText: "x", fullName: "Pro E2E", email, currentTitle: "Software Engineer", yearsExperience: 1, skills: [], experience: [], education: [], rawJson: {} } });
    }
    const token = randomBytes(32).toString("hex");
    await db.session.create({ data: { sessionToken: token, userId: u.id, expires: new Date(Date.now() + 6 * 3600 * 1000) } });
    writeFileSync(flag("token-file", "e2e-session.txt"), token);
    console.log(`setup: user ${u.id}, a 6-hour session written to the token file`);
  } else if (step === "status") {
    await status();
  } else if (step === "expect") {
    const want = args[1];
    const { plan, subs } = await status();
    const latest = subs[subs.length - 1]?.status ?? "none";
    const pass = want === plan.plan || want === latest;
    console.log(pass ? `PASS expect ${want}` : `FAIL expect ${want} (plan ${plan.plan}, latest ${latest})`);
    process.exitCode = pass ? 0 : 1;
  } else if (step === "renew-fail") {
    const u = await user();
    const sub = await db.subscription.findFirstOrThrow({ where: { userId: u.id, status: "active" }, orderBy: { createdAt: "desc" } });
    const at = new Date(Date.now() + 2 * 60 * 1000).toISOString();
    await patchSubscription(sub.id, { next_billing_date: at });
    console.log(`renewal of ${sub.id} brought forward to ${at}`);
  } else if (step === "swipe") {
    const u = await user();
    const count = Number(args[1] ?? 1);
    let co = { id: "" };
    let went = 0;
    let refusal = "";
    for (let i = 0; i < count; i += 1) {
      // A new company every 3 jobs, so the weekly company cap stays out of the way.
      if (i % 3 === 0) co = await db.company.create({ data: { source: "mock", slug: `e2e-${u.id}-${Date.now()}-${i}`, name: `E2E Co ${i}`, active: false } });
      const job = await db.job.create({ data: { source: "mock", externalId: `e2e-${u.id}-${Date.now()}-${i}`, companyId: co.id, title: `Software Engineer ${i} ${Date.now() % 100000}`, location: "Bengaluru, India", country: "IN", remoteType: "unknown", description: "Software Engineer. 0-2 years.", applyUrl: "http://localhost:3200/mock/greenhouse", postedAt: new Date(), fetchedAt: new Date(), raw: {} } });
      const result = await swipeRight(u.id, job.id, hold);
      if (result.ok) went += 1;
      else refusal = result.reason === "blocked" ? result.rule : result.reason;
    }
    console.log(`swipe: ${went} of ${count} went${refusal ? `; refused: ${refusal}` : ""}`);
  } else if (step === "cancel-all") {
    const u = await user();
    console.log(`cancelled ${await cancelAllForDeletion(u.id)} subscription(s) at Dodo`);
  } else if (step === "cleanup") {
    const u = await db.user.findUnique({ where: { email } });
    if (u) {
      const companies = await db.company.findMany({ where: { slug: { startsWith: `e2e-${u.id}` } }, select: { id: true } });
      await deleteAccount(u.id);
      await db.job.deleteMany({ where: { companyId: { in: companies.map((c) => c.id) } } });
      await db.company.deleteMany({ where: { id: { in: companies.map((c) => c.id) } } });
      console.log("cleanup: subscriptions cancelled at Dodo, user and mock jobs deleted");
    }
  } else {
    console.log("steps: setup | status | expect <state> | renew-fail | swipe <n> | cancel-all | cleanup");
  }
  await db.$disconnect();
}

main().catch(async (error) => {
  console.error(error instanceof Error ? error.message : error);
  await db.$disconnect();
  process.exit(1);
});
