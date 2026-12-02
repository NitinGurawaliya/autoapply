import { db } from "@/lib/db";

// For scripts/naukri-container.ps1 (K21): prints how many signed-in-site runs are live now (an apply on Naukri or Hirist
// beating in the last 3 minutes, or a sign-in being made in the last 10), so the container is never replaced mid-run.
async function main() {
  const [row] = await db.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM "Application" a JOIN "Job" j ON j.id = a."jobId"
    WHERE j.source IN ('naukri', 'hirist') AND a.status IN ('inspecting', 'filling', 'submitting')
      AND a."heartbeatAt" > now() - interval '3 minutes'`;
  const signIns = await db.siteConnection.count({ where: { status: "connecting", updatedAt: { gte: new Date(Date.now() - 10 * 60e3) } } });
  console.log(`BUSY ${row.n + signIns}`);
}

main().finally(() => db.$disconnect());
