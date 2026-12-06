import { db } from "../src/lib/db";
async function main() {
  const [c] = await db.$queryRaw<Array<{ all: number; open: number }>>`SELECT count(*)::int AS all, count(*) FILTER (WHERE "closedAt" IS NULL)::int AS open FROM "Job"`;
  console.log(c);
  for (const open of [false, true]) {
    const plan = await db.$queryRawUnsafe<Array<{ "QUERY PLAN": string }>>(`EXPLAIN ANALYZE SELECT j.id, array_agg(s.i) FROM unnest(array[1,2,3,4,5,6,7,8], array['python','react','sql','aws','docker','java','typescript','node js']) AS s(i, parts) JOIN "Job" j ON j.terms @> string_to_array(s.parts, ' ') ${open ? `WHERE j."closedAt" IS NULL` : ""} GROUP BY j.id`);
    console.log(open ? "open only:" : "all:", plan.at(-1)?.["QUERY PLAN"]);
  }
  await db.$disconnect();
}
main();
