// A job Apply would refuse is marked up front (src/modules/jobs/held.ts): the same role already applied to under another
// listing (another board account of one employer), and an employer at its weekly limit. Throwaway rows: a test user, an
// employer with two board accounts, mock jobs; nothing is queued or sent. npx tsx scripts/held-test.ts
import { db } from "../src/lib/db";
import { deleteAccount } from "../src/modules/account";
import { heldHistory, heldReason } from "../src/modules/jobs/held";

let failed = 0;
function ok(name: string, pass: boolean, detail = "") {
  if (!pass) failed += 1;
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}
const stamp = Date.now();

async function main() {
  const employer = await db.employer.create({ data: { slug: `held-${stamp}`, name: `Held ${stamp}`, nameKey: `held${stamp}`, domain: null } });
  const other = await db.employer.create({ data: { slug: `held-other-${stamp}`, name: `Held Other ${stamp}`, nameKey: `heldother${stamp}`, domain: null } });
  const company = (tag: string, employerId: string) => db.company.create({ data: { source: "mock", slug: `held-${stamp}-${tag}`, name: `Held Co ${tag} ${stamp}`, active: false, employerId } });
  const gh = await company("gh", employer.id);
  const lever = await company("lv", employer.id);
  const elsewhere = await company("else", other.id);
  const job = (companyId: string, tag: string, title: string) =>
    db.job.create({ data: { source: "mock", externalId: `held-${stamp}-${tag}`, companyId, title, location: "Bengaluru", country: "IN", remoteType: "unknown", description: "Fixture", applyUrl: "http://localhost:3000/mock/greenhouse", postedAt: new Date(), fetchedAt: new Date(), raw: {} } });
  const a = await job(gh.id, "a", "Platform Engineer");
  const b = await job(lever.id, "b", "Platform Engineer"); // the same role on the employer's other board account
  const c = await job(lever.id, "c", "Data Engineer");
  const d = await job(gh.id, "d", "Mobile Engineer");
  const e = await job(gh.id, "e", "QA Engineer");
  const f = await job(elsewhere.id, "f", "Platform Engineer"); // another employer, same title
  const user = await db.user.create({ data: { email: `held-${stamp}@swipeapply.local`, name: "held" } });
  await db.profile.create({ data: { userId: user.id, isTest: true, resumeKey: "x", resumeText: "x", fullName: "Held", email: user.email, skills: [], experience: [], education: [], rawJson: {} } });
  const apply = (jobId: string, status = "submitted") => db.application.create({ data: { userId: user.id, jobId, status, fields: [], pendingQuestions: [] } });
  const as = (row: { companyId: string; title: string }, employerId: string | null) => ({ employerId, companyId: row.companyId, title: row.title });
  try {
    const none = await heldHistory(user.id);
    ok("no applications: nothing is held", [a, b, c].every((row) => heldReason(none, as(row, employer.id), "Held") === null));

    await apply(a.id);
    const one = await heldHistory(user.id);
    ok("the same role on the employer's other board account is held, with the reason", heldReason(one, as(b, employer.id), "Held") === "You already applied to this role", String(heldReason(one, as(b, employer.id), "Held")));
    ok("a different role at that employer is not held", heldReason(one, as(c, employer.id), "Held") === null);
    ok("the same title at another employer is not held", heldReason(one, as(f, other.id), "Held Other") === null);

    await apply(d.id, "failed"); // a failed application does not count (guards-test), so its role stays open
    const failedOne = await heldHistory(user.id);
    ok("a failed application holds nothing", heldReason(failedOne, as(d, employer.id), "Held") === null);

    await apply(c.id);
    const two = await heldHistory(user.id);
    ok("under the weekly limit nothing else is held", heldReason(two, as(e, employer.id), "Held") === null, `limit ${two.cap}`);
    for (let i = 0; i < two.cap - 2; i += 1) {
      const extra = await job(gh.id, `x${i}`, `Extra Role ${i}`);
      await apply(extra.id);
    }
    const capped = await heldHistory(user.id);
    const line = heldReason(capped, as(e, employer.id), "Held");
    ok("at the weekly limit every other role there is held, with the limit", !!line && line.startsWith("Weekly limit reached at Held"), String(line));
    ok("a role already applied to says so before the limit", heldReason(capped, as(b, employer.id), "Held") === "You already applied to this role");
    ok("another employer is not held by this one's limit", heldReason(capped, as(f, other.id), "Held Other") === null);
  } finally {
    await db.application.deleteMany({ where: { userId: user.id } });
    await deleteAccount(user.id).catch(() => undefined);
    await db.job.deleteMany({ where: { companyId: { in: [gh.id, lever.id, elsewhere.id] } } });
    await db.company.deleteMany({ where: { id: { in: [gh.id, lever.id, elsewhere.id] } } });
    await db.employer.deleteMany({ where: { id: { in: [employer.id, other.id] } } });
    await db.$disconnect();
  }
  console.log(failed === 0 ? "PASS held-test" : `FAIL held-test (${failed})`);
  process.exit(failed === 0 ? 0 : 1);
}
main();
