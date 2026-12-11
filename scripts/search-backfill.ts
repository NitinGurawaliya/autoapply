// Q2 (docs/search/TDD.md 4.1): fills Job.search, Job.cities and Job.department for rows written before migrations
// job_search and job_department, 5,000 a batch, then prints the coverage the task checks. Re-runnable.
//   npx tsx scripts/search-backfill.ts [--missing]
import { db } from "../src/lib/db";
import { departmentOf } from "../src/lib/department";
import { cityKeys } from "../src/modules/jobs/cities";

const BATCH = 5000;

async function main() {
  // --missing: rows the trigger has not filled yet, or that have no department (written before job_department).
  const missing = process.argv.includes("--missing");
  let after = "";
  let done = 0;
  const started = Date.now();
  for (;;) {
    const rows = missing
      ? await db.$queryRaw<Array<{ id: string; title: string; function: string | null; location: string; offices: unknown; remoteType: string }>>`
          SELECT id, title, "function", location, raw -> 'offices' AS offices, "remoteType" FROM "Job" WHERE id > ${after} AND (search IS NULL OR department IS NULL) ORDER BY id LIMIT ${BATCH}`
      : await db.$queryRaw<Array<{ id: string; title: string; function: string | null; location: string; offices: unknown; remoteType: string }>>`
          SELECT id, title, "function", location, raw -> 'offices' AS offices, "remoteType" FROM "Job" WHERE id > ${after} ORDER BY id LIMIT ${BATCH}`;
    if (rows.length === 0) break;
    const ids = rows.map((row) => row.id);
    // The same function the trigger calls, so a backfilled row equals one written later.
    await db.$executeRaw`
      UPDATE "Job" AS j SET search = job_search_vector(j.title, j.skills, c.name, j.description)
      FROM "Company" AS c WHERE c.id = j."companyId" AND j.id = ANY(${ids}::text[]) AND (${!missing} OR j.search IS NULL)`;
    const cities = rows.map((row) => {
      const offices = Array.isArray(row.offices) ? row.offices.filter((office): office is string => typeof office === "string") : [];
      return { id: row.id, c: cityKeys(row.location, offices, row.remoteType === "remote"), d: departmentOf(row) };
    });
    await db.$executeRaw`
      UPDATE "Job" AS j SET cities = ARRAY(SELECT jsonb_array_elements_text(v.c)), department = v.d
      FROM jsonb_to_recordset(${JSON.stringify(cities)}::jsonb) AS v(id text, c jsonb, d text) WHERE j.id = v.id`;
    done += rows.length;
    after = rows[rows.length - 1].id;
    console.log(`${done} rows, ${Math.round((Date.now() - started) / 1000)} s`);
  }
  const [cover] = await db.$queryRaw<Array<{ open: number; searchable: number; india: number; placed: number }>>`
    SELECT count(*)::int AS open,
      count(*) FILTER (WHERE search IS NOT NULL)::int AS searchable,
      count(*) FILTER (WHERE eligibility IN ('india', 'remote_india'))::int AS india,
      count(*) FILTER (WHERE eligibility IN ('india', 'remote_india') AND cardinality(cities) > 0)::int AS placed
    FROM "Job" WHERE "closedAt" IS NULL`;
  const share = cover.india ? (cover.placed / cover.india) * 100 : 0;
  console.log(`open jobs ${cover.open}, with search ${cover.searchable}; open India jobs ${cover.india}, with a city ${cover.placed} (${share.toFixed(1)} %)`);
  const pass = cover.searchable === cover.open && share >= 95;
  console.log(pass ? "PASS search-backfill" : "FAIL search-backfill");
  await db.$disconnect();
  process.exit(pass ? 0 : 1);
}

main().catch(async (error) => {
  console.error(error);
  await db.$disconnect();
  process.exit(1);
});
