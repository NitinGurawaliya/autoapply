import { db } from "../src/lib/db";
async function main() {
  const since = new Date("2026-11-30T13:40:00Z");
  for (let i = 0; i < 70; i++) {
    const run = await db.ingestRun.findFirst({ where: { startedAt: { gte: since } }, orderBy: { startedAt: "desc" } });
    if (run?.finishedAt) {
      const [w] = await db.$queryRaw<Array<{ read: number; refused: number; failed: number; india: number }>>`
        SELECT count(*)::int read, count(*) FILTER (WHERE "lastError" LIKE '%refused%')::int refused,
               count(*) FILTER (WHERE "lastError" IS NOT NULL AND "lastError" NOT LIKE '%refused%')::int failed,
               coalesce(sum("indiaOpen") FILTER (WHERE "lastError" IS NULL), 0)::int india
        FROM "Company" WHERE source = 'workable' AND "lastFetchedAt" >= ${run.startedAt}`;
      const [stuck] = await db.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int n FROM "Company" WHERE source='workable' AND active AND "lastError" LIKE '% 429%'`;
      console.log(`run ${run.id} ${run.startedAt.toISOString().slice(11, 16)}-${run.finishedAt.toISOString().slice(11, 16)} UTC: ${run.companies} companies, ${run.failed} failed, ${run.createdEligible} new India jobs`);
      console.log(`workable in this run: ${w.read} read, ${w.refused} refused, ${w.failed} other errors; still marked 429 from before: ${stuck.n}`);
      break;
    }
    await new Promise((r) => setTimeout(r, 90_000));
  }
  await db.$disconnect();
}
main();
