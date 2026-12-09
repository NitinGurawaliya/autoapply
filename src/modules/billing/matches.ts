import { rankedFeed } from "@/modules/jobs";
import type { MatchRow } from "./price";

/**
 * Phase B (docs/payments/TDD.md 5.2): what Pro unlocks, for the paywall. The user's whole ranked list (every job not yet
 * swiped that passes the match floor, best first): its length is "N jobs match your resume", its head the rows shown.
 * Built from the feed's own cache, so the numbers agree with the deck.
 */
export async function proMatches(userId: string, limit = 60): Promise<{ total: number; jobs: MatchRow[] }> {
  // Best fit first: the feed's own order also weighs freshness and spread, the paywall promises "ranked by fit".
  const jobs = [...(await rankedFeed(userId)).jobs].sort((a, b) => b.score - a.score);
  return {
    total: jobs.length,
    jobs: jobs.slice(0, limit).map((job) => ({
      id: job.id,
      title: job.title,
      company: job.company,
      city: job.location.split(",")[0]?.trim() || job.location,
      score: job.score,
      reason: job.reason,
      logoUrl: job.logoUrl,
    })),
  };
}
