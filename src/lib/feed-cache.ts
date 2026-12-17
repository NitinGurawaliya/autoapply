import { ownServer } from "@/lib/own-server";

/**
 * Each user's scored feed, kept for a minute in this server process (modules/jobs/match.ts listFeed). The feed only
 * changes when the user swipes, edits their profile or preferred locations, or new jobs arrive (ingest, every 6 h),
 * so a visit within the minute skips the round trips to the database. Writes that change the feed call forgetFeed;
 * new jobs and company results show up when the minute is over. Per process: another server instance, or the
 * worker, keeps its own copy, and the minute bounds how old any copy can be.
 */
const TTL_MS = 60_000;

/**
 * On our own server (lib/own-server.ts) a copy older than the minute is still shown, up to KEPT_MS, while a new one is
 * built behind it (match.ts rankedFeed): a build takes seconds, and a person coming back should not wait for it. A swipe
 * or a profile edit still changes or drops the copy at once.
 */
const KEPT_MS = ownServer ? 15 * 60_000 : TTL_MS;

// On globalThis, like the Prisma client: Next.js bundles route handlers and pages separately, and a plain module-level
// Map would give each bundle its own copy (a swipe saved by /api/swipes would not clear the copy the feed page reads).
// `degraded`: the model's verdict is missing for part of the shortlist (a failed call); the daily set is not built from it.
// `extra`: what the build found besides the cards (the gate pool's size and a sample, for the daily reveal, Phase R).
const holder = globalThis as unknown as { wingmanFeedCache?: Map<string, { at: number; value: unknown; degraded?: boolean; extra?: unknown }> };
const cache = (holder.wingmanFeedCache ??= new Map());
// Goes up with every swipe or edit of a user, so a build that started before one is not kept after it.
const changes = ((globalThis as unknown as { wingmanFeedChanges?: Map<string, number> }).wingmanFeedChanges ??= new Map());
export const feedVersion = (userId: string) => changes.get(userId) ?? 0;
const changed = (userId: string) => changes.set(userId, feedVersion(userId) + 1);

/** Whether the kept copy is older than the minute: shown, but a new one is due. */
export function cachedFeedDue(userId: string, filtersKey: string): boolean {
  const hit = cache.get(`${userId}\u0000${filtersKey}`);
  return !hit || Date.now() - hit.at > TTL_MS;
}

export function cachedFeed<T>(userId: string, filtersKey: string): T | undefined {
  const hit = cache.get(`${userId}\u0000${filtersKey}`);
  if (!hit || Date.now() - hit.at > KEPT_MS) return undefined;
  return hit.value as T;
}

/** Whether the cached feed (cachedFeed) was scored with verdicts missing; false when none is cached. */
export function cachedFeedDegraded(userId: string, filtersKey: string): boolean {
  return cache.get(`${userId}\u0000${filtersKey}`)?.degraded === true;
}

/** What the cached build found besides its cards (rememberFeed's `extra`); undefined when none is cached. */
export function cachedFeedExtra<T>(userId: string, filtersKey: string): T | undefined {
  const hit = cache.get(`${userId}\u0000${filtersKey}`);
  if (!hit || Date.now() - hit.at > KEPT_MS) return undefined;
  return hit.extra as T | undefined;
}

export function rememberFeed(userId: string, filtersKey: string, value: unknown, degraded = false, extra?: unknown) {
  // Old entries go when they are next read; this keeps the map from growing with users who never come back.
  if (cache.size > 2000) for (const [key, entry] of cache) if (Date.now() - entry.at > KEPT_MS) cache.delete(key);
  cache.set(`${userId}\u0000${filtersKey}`, { at: Date.now(), value, degraded, extra });
}

/**
 * The match score this user's feed showed for a job, from any of their cached feeds still under a minute old; null when
 * none holds it (an older feed, another server instance, a job opened by its link). A swipe checks min_match_score
 * against this, the number on the card, so the card and the swipe cannot disagree (1 Nov verification, finding 3).
 */
export function cachedFeedScore(userId: string, jobId: string): number | null {
  for (const [key, entry] of cache) {
    if (!key.startsWith(`${userId}\u0000`) || Date.now() - entry.at > KEPT_MS || !Array.isArray(entry.value)) continue;
    const job = (entry.value as Array<{ id?: unknown; score?: unknown }>).find((item) => item?.id === jobId);
    if (job && typeof job.score === "number") return job.score;
  }
  return null;
}

/**
 * After a swipe: take the swiped job out of this user's cached feeds instead of dropping them, so the deck's refill
 * stays a cache hit (e2e 18 Nov: forgetting the feed on every swipe made each refill rebuild it, 14-42 s, and fast
 * swiping queued those rebuilds for up to a minute). The skipped view changes with a swipe, so it is dropped. Caps the
 * swipe may have reached (a company's weekly limit) show when the minute is over; the swipe itself checks them.
 */
export function dropFromFeed(userId: string, jobId: string) {
  changed(userId);
  for (const [key, entry] of cache) {
    if (!key.startsWith(`${userId}\u0000`)) continue;
    if (key.endsWith("|skipped") || !Array.isArray(entry.value)) cache.delete(key);
    else entry.value = (entry.value as Array<{ id?: unknown }>).filter((item) => item?.id !== jobId);
  }
}

/** Drop every cached feed of this user (all filters): after a profile edit or a change of preferred locations. */
export function forgetFeed(userId: string) {
  changed(userId);
  for (const key of cache.keys()) if (key.startsWith(`${userId}\u0000`)) cache.delete(key);
}
