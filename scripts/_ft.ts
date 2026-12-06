import { PrismaClient } from "@prisma/client";
const base = new PrismaClient({ omit: { job: { terms: true } }, log: [{ emit: "event", level: "query" }] });
const slow: Array<[number, string]> = [];
base.$on("query", (e) => { if (e.duration > 150) slow.push([e.duration, e.query.replace(/\s+/g, " ").slice(0, 200)]); });
(globalThis as unknown as { prisma: unknown }).prisma = base;
async function main() {
  const { db } = await import("../src/lib/db");
  const { rankedFeed } = await import("../src/modules/jobs/match");
  const [u] = await db.$queryRaw<Array<{ userId: string }>>`SELECT "userId" FROM "DailySet" WHERE "day" = (now() AT TIME ZONE 'Asia/Kolkata')::date ORDER BY cardinality("jobIds") DESC LIMIT 1`;
  const t = Date.now();
  await rankedFeed(u.userId);
  console.log("rankedFeed", Date.now() - t, "ms");
  for (const [d, q] of slow.sort((a, b) => b[0] - a[0]).slice(0, 8)) console.log(d, "ms |", q);
  await db.$disconnect();
}
main();
