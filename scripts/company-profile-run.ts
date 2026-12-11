// C3: read the facts of the employers due (docs/companies/TDD.md 4.2), most jobs first, and print what was filled.
//   npx tsx scripts/company-profile-run.ts --limit 943 [--min-jobs 20]
//   npx tsx scripts/company-profile-run.ts --slug razorpay,infosys   (those companies now, due or not)
// The worker does the same every night (worker/handlers/company-profile.ts); this runs it by hand.
import { db } from "../src/lib/db";
import { readCompanyFacts } from "../src/modules/jobs/company-profile";

const arg = (name: string, fallback: number) => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? Number(process.argv[at + 1]) : fallback;
};
const slugArg = () => {
  const at = process.argv.indexOf("--slug");
  return at >= 0 ? (process.argv[at + 1] ?? "").split(",").map((slug) => slug.trim()).filter(Boolean) : [];
};

async function main() {
  const started = Date.now();
  const run = await readCompanyFacts({ limit: arg("--limit", 50), minJobs: arg("--min-jobs", 1), slugs: slugArg(), log: console.log });
  const [share] = await db.$queryRaw<Array<{ top: number; facts: number; about: number; industry: number; either: number }>>`
    SELECT count(*)::int AS top,
           count(*) FILTER (WHERE p."wikidataId" IS NOT NULL)::int AS facts,
           count(*) FILTER (WHERE p.about IS NOT NULL)::int AS about,
           count(*) FILTER (WHERE p.industry IS NOT NULL)::int AS industry,
           count(*) FILTER (WHERE p.industry IS NOT NULL OR p.about IS NOT NULL)::int AS either
    FROM "Employer" e LEFT JOIN "EmployerProfile" p ON p."employerId" = e.id
    WHERE e."openJobs" + e."privateJobs" >= 20`;
  console.log(`done in ${Math.round((Date.now() - started) / 1000)} s: ${JSON.stringify(run)}`);
  console.log(`employers with 20+ jobs: ${JSON.stringify(share)}`);
}

main().finally(() => db.$disconnect());
