import type { Job } from "pg-boss";
import { readCompanyFacts } from "@/modules/jobs/company-profile";

// Up to this many companies a night: the due ones with the most jobs first, so the whole list turns over in about a
// month and the busiest companies every 60 days (docs/companies/TDD.md 4.2).
const PER_NIGHT = 600;

/** The `company-profile` queue (Phase C, C3): the nightly read of company facts. Counts are logged, never text. */
export async function handleCompanyProfile(jobs: Job<{ limit?: number }>[]) {
  for (const job of jobs) {
    const run = await readCompanyFacts({ limit: Math.min(Math.max(job.data?.limit ?? PER_NIGHT, 1), 5000) });
    console.log(`company-profile ${JSON.stringify(run)}`);
  }
}
