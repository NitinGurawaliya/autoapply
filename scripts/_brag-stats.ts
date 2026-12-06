// Aggregate counts for the brag video (no rows about people): companies, jobs, per source.
import { db as prisma } from "../src/lib/db";
async function main() {
  const [companies, jobs, open, bySrc, coBySrc] = await Promise.all([
    prisma.company.count(),
    prisma.job.count(),
    prisma.job.count({ where: { closedAt: null } }),
    prisma.job.groupBy({ by: ["source"], _count: { _all: true }, orderBy: { _count: { source: "desc" } } }),
    prisma.company.groupBy({ by: ["source"], _count: { _all: true } }),
  ]);
  console.log(JSON.stringify({ companies, jobs, open, jobsBySource: bySrc.map((r) => [r.source, r._count._all]), companiesBySource: coBySrc.map((r) => [r.source, r._count._all]) }, null, 1));
}
main().finally(() => prisma.$disconnect());
