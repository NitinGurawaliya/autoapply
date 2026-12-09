// Phase B (docs/payments/TDD.md 4.5, 7): the free allowance in swipeRight and applyToAll. Free sends free_applies_per_day
// and the next is refused with nothing recorded; Pro (a synced active subscription) sends past it; PRO_PLAN unset caps
// nobody. Temporary test users, mock jobs at several companies (the weekly company cap stays out of the way); the queue
// is held, so no application runs. npx tsx scripts/billing-gate-test.ts
import { db } from "../src/lib/db";
import { deleteAccount } from "../src/modules/account";
import { applyToAll, boardSupported, swipeRight } from "../src/modules/apply/lifecycle";
import { loadRules } from "../src/modules/governance";
import { planOf, setDodoTransport, syncSubscription } from "../src/modules/billing";

let failed = 0;
function ok(name: string, pass: boolean, detail = "") {
  if (!pass) failed += 1;
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}
const stamp = Date.now();
const hold = async () => "held";
// Account deletion asks Dodo to cancel; here Dodo is a stand-in that accepts.
setDodoTransport(async () => ({ status: 200, json: {} }));

async function person(tag: string) {
  const user = await db.user.create({ data: { email: `gate-${tag}-${stamp}@example.com`, name: "gate" } });
  await db.profile.create({ data: { userId: user.id, isTest: true, resumeKey: "x", resumeText: "x", fullName: "Gate", email: user.email, currentTitle: "Software Engineer", yearsExperience: 1, skills: [], experience: [], education: [], rawJson: {} } });
  return user;
}

async function main() {
  const rules = loadRules();
  const free = rules.free_applies_per_day;
  const perCompany = rules.max_per_company_per_week;
  const total = free + 4;
  const companies = [];
  for (let c = 0; c < Math.ceil(total / perCompany); c += 1) companies.push(await db.company.create({ data: { source: "mock", slug: `gate-${c}-${stamp}`, name: `Gate Co ${c} ${stamp}`, active: false } }));
  const jobs = [];
  for (let i = 0; i < total; i += 1) {
    jobs.push(
      await db.job.create({
        data: { source: "mock", externalId: `gate-${i}-${stamp}`, companyId: companies[Math.floor(i / perCompany)].id, title: `Software Engineer ${String.fromCharCode(65 + i)} Team ${i}`, location: "Bengaluru, India", country: "IN", remoteType: "unknown", description: "Software Engineer. 0-2 years of experience.", applyUrl: "http://localhost:3000/mock/greenhouse", postedAt: new Date(), fetchedAt: new Date(), raw: {} },
      }),
    );
  }
  const users: string[] = [];
  try {
    process.env.PRO_PLAN = "1";
    const a = await person("free");
    users.push(a.id);
    let sent = 0;
    for (let i = 0; i < free; i += 1) if ((await swipeRight(a.id, jobs[i].id, hold)).ok) sent += 1;
    ok(`Free sends ${free}`, sent === free, `${sent}`);
    const over = await swipeRight(a.id, jobs[free].id, hold);
    ok("the next is refused: free_plan_daily_limit", !over.ok && over.reason === "blocked" && over.rule === "free_plan_daily_limit", JSON.stringify(over));
    // A Naukri job past the allowance: the paywall's rule, not Naukri's own refusal (owner, 10 Dec: the swipe said
    // "That's all on Naukri for today" and no paywall opened). This user has no Naukri account, which Naukri refuses too.
    const naukriJob = await db.job.create({
      data: { source: "naukri", externalId: `gate-naukri-${stamp}`, companyId: companies[companies.length - 1].id, title: "Python Developer Naukri", location: "Bengaluru, India", country: "IN", remoteType: "unknown", description: "Python Developer. 0-2 years.", applyUrl: "https://www.naukri.com/job-listings-gate", postedAt: new Date(), fetchedAt: new Date(), raw: {} },
    });
    const overNaukri = await swipeRight(a.id, naukriJob.id, hold);
    if (!boardSupported("naukri")) console.log("skip a Naukri job past the allowance (run with ENABLE_NAUKRI=1 ENABLE_NAUKRI_APPLY=1)");
    else ok("a Naukri job past the allowance gets free_plan_daily_limit (the paywall), not a Naukri refusal", !overNaukri.ok && overNaukri.reason === "blocked" && overNaukri.rule === "free_plan_daily_limit", JSON.stringify(overNaukri));
    const swipes = await db.swipe.count({ where: { userId: a.id } });
    const apps = await db.application.count({ where: { userId: a.id } });
    ok("nothing recorded for the refused one (the job stays in the feed)", swipes === free && apps === free, `${swipes} swipes, ${apps} applications`);
    const passedEvent = await db.applicationEvent.findFirst({ where: { application: { userId: a.id }, type: "rule_check" }, orderBy: { createdAt: "desc" } });
    ok("the passing swipe_right check records the plan in its event", passedEvent?.message === "swipe_right passed (free)", passedEvent?.message);

    // Upgrade: Dodo says active; the same job now goes.
    await syncSubscription(`sub_gate_${stamp}`, {
      hintUserId: a.id,
      fetched: { subscription_id: `sub_gate_${stamp}`, status: "active", product_id: "pdt_stub", customer: { customer_id: `cus_gate_${stamp}` }, metadata: { userId: a.id }, next_billing_date: new Date(Date.now() + 30 * 864e5).toISOString(), recurring_pre_tax_amount: 39900, currency: "INR", created_at: new Date().toISOString() },
    });
    ok("the subscription makes the user Pro", (await planOf(a.id)).plan === "pro");
    const proSwipe = await swipeRight(a.id, jobs[free].id, hold);
    const proSwipe2 = await swipeRight(a.id, jobs[free + 1].id, hold);
    ok(`Pro sends past ${free}: the refused job goes now, and another`, proSwipe.ok && proSwipe2.ok);
    const proEvent = proSwipe.ok ? await db.applicationEvent.findFirst({ where: { applicationId: proSwipe.applicationId, type: "rule_check" } }) : null;
    ok("the event says pro", proEvent?.message === "swipe_right passed (pro)", proEvent?.message);

    // On hold (renewal failed): Free again, and capped (already past 12 today).
    await db.subscription.update({ where: { id: `sub_gate_${stamp}` }, data: { status: "on_hold" } });
    const held = await swipeRight(a.id, jobs[free + 2].id, hold);
    ok("on hold: back to Free, refused", !held.ok && held.reason === "blocked" && held.rule === "free_plan_daily_limit");

    // applyToAll on Free stops at the allowance and names it.
    const b = await person("all");
    users.push(b.id);
    for (let i = 0; i < free - 2; i += 1) await swipeRight(b.id, jobs[i].id, hold);
    // Three jobs at a company this user has not applied to, so only the allowance (2 left) holds them.
    const fresh = companies[companies.length - 2];
    const atFresh = jobs.filter((job) => job.companyId === fresh.id).map((job) => job.id);
    const all = await applyToAll(b.id, atFresh, hold);
    ok("applyToAll on Free sends what the allowance leaves (2) and holds the rest under free_plan_daily_limit", all.sent.length === 2 && all.heldBy === "free_plan_daily_limit", JSON.stringify({ ...all, sent: all.sent.length }));

    // PRO_PLAN unset: nobody is capped (today's behaviour).
    process.env.PRO_PLAN = "";
    const c = await person("off");
    users.push(c.id);
    let offSent = 0;
    for (let i = 0; i < free + 1; i += 1) if ((await swipeRight(c.id, jobs[i].id, hold)).ok) offSent += 1;
    ok(`PRO_PLAN unset: a Free user sends ${free + 1}`, offSent === free + 1, `${offSent}`);
  } finally {
    for (const id of users) await deleteAccount(id).catch((e) => console.log("cleanup", (e as Error).message));
    await db.job.deleteMany({ where: { externalId: { startsWith: "gate-" }, companyId: { in: companies.map((co) => co.id) } } });
    await db.company.deleteMany({ where: { id: { in: companies.map((co) => co.id) } } });
    setDodoTransport(null);
  }
  console.log(failed === 0 ? "PASS billing-gate-test" : `FAIL billing-gate-test (${failed})`);
  await db.$disconnect();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error(error);
  await db.$disconnect();
  process.exit(1);
});
