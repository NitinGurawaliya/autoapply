// The daily jobsinblr run's choices (modules/jobs/jobsinblrIngest.ts), no network and no writes: which listed jobs are
// read (new and recent), which are stamped seen (ours), and the company slug.
//   npx tsx scripts/jobsinblr-ingest-test.ts
import { companySlugOf, planJobsinblr } from "../src/modules/jobs/jobsinblrIngest";

const now = Date.parse("2026-12-11T00:00:00Z");
const day = (n: number) => new Date(now - n * 24 * 60 * 60 * 1000).toISOString();
const job = (id: string, posted: number) => ({ id, title: "Python Developer", company: "Acme", via: "naukri", postedAt: day(posted) });

const failures: string[] = [];
const check = (name: string, ok: boolean) => {
  if (!ok) failures.push(name);
};

const plan = planJobsinblr([job("a", 1), job("b", 2), job("c", 6), job("d", 10), job("e", 12)], new Set(["b", "e"]), now, 7);
check("ours are seen, whatever their age", JSON.stringify(plan.seen) === JSON.stringify(["b", "e"]));
check("new and within 7 days are read", JSON.stringify(plan.todo.map((j) => j.id)) === JSON.stringify(["a", "c"]));
check("new but older than 7 days are left", plan.old === 1);
check("nothing read twice: an imported job is never in todo", !plan.todo.some((j) => j.id === "b"));

const byName = new Map([["nobroker", "held-slug"]]);
check("Naukri's group from the logo", companySlugOf("NoBroker", "https://img.naukimg.com/logo_images/groups/v1/mobile/1194340.gif", byName) === "1194340");
check("else the company we hold by name", companySlugOf("No Broker", null, byName) === "held-slug");
check("else its name", companySlugOf("Acme Labs Pvt. Ltd.", null, byName) === "acme-labs-pvt-ltd");

if (failures.length > 0) {
  console.log(`FAIL jobsinblr-ingest-test: ${failures.join("; ")}`);
  process.exitCode = 1;
} else console.log("PASS jobsinblr-ingest-test: 7 checks");
