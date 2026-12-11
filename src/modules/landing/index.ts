import { db } from "@/lib/db";

// What the public landing page ("/", signed out) shows from our own data (docs/tasks/11-landing.md, L1): counts, the
// jobs in the hero's deck. Jobs and companies only: nothing here reads a person's
// name, resume, answers or contact details, and test profiles (which only ever run on the mock forms) are left out.

export type LandingStats = { sent: number; companies: number; questions: number; medianSeconds: number | null; openJobs: number; newToday: number };
export type DeckJob = { id: string; title: string; location: string; experienceMin: number | null; postedAt: Date; company: string; logoUrl: string | null };

const OPEN_INDIA = `j."closedAt" IS NULL AND j.eligibility IN ('india', 'remote_india')`;

/** Applications sent (real profiles), the form questions they answered, the usual time for one, and the open jobs. */
export async function landingStats(): Promise<LandingStats> {
  const [sent] = await db.$queryRawUnsafe<Array<{ sent: number; companies: number; questions: number; median: number | null }>>(`
    SELECT count(*)::int AS sent,
           count(DISTINCT coalesce(c."employerId", c.id))::int AS companies,
           coalesce(sum(CASE WHEN jsonb_typeof(a.fields) = 'array' THEN jsonb_array_length(a.fields) ELSE 0 END), 0)::int AS questions,
           round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (a."submittedAt" - a."createdAt"))))::int AS median
    FROM "Application" a
    JOIN "Profile" p ON p."userId" = a."userId" AND p."isTest" = false
    JOIN "Job" j ON j.id = a."jobId"
    JOIN "Company" c ON c.id = j."companyId"
    WHERE a.status = 'submitted' AND a."submittedAt" IS NOT NULL`);
  const [jobs] = await db.$queryRawUnsafe<Array<{ open: number; fresh: number }>>(`
    SELECT count(*)::int AS open, count(*) FILTER (WHERE j."firstSeenAt" > now() - interval '24 hours')::int AS fresh
    FROM "Job" j WHERE ${OPEN_INDIA}`);
  return {
    sent: sent?.sent ?? 0,
    companies: sent?.companies ?? 0,
    questions: sent?.questions ?? 0,
    medianSeconds: sent?.median ?? null,
    openJobs: jobs?.open ?? 0,
    newToday: jobs?.fresh ?? 0,
  };
}

/** A few real open tech jobs in India for the hero's deck: one per employer, employers with a logo, newest first. */
export async function deckJobs(n = 4): Promise<DeckJob[]> {
  return db.$queryRawUnsafe<DeckJob[]>(
    `
    SELECT * FROM (
      SELECT DISTINCT ON (e.id) j.id, j.title, j.location, j."experienceMin", j."postedAt", e.name AS company, e."logoUrl"
      FROM "Job" j
      JOIN "Company" c ON c.id = j."companyId"
      JOIN "Employer" e ON e.id = c."employerId"
      WHERE ${OPEN_INDIA} AND j.function IN ('engineering', 'data_ai') AND j."postedAt" > now() - interval '7 days'
        AND e."logoUrl" IS NOT NULL AND e."openIndia" >= 20 AND length(j.title) BETWEEN 8 AND 44 AND length(j.location) BETWEEN 3 AND 28
      ORDER BY e.id, j."postedAt" DESC
    ) picked ORDER BY "postedAt" DESC LIMIT $1`,
    n,
  );
}
