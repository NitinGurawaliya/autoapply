import { db } from "@/lib/db";
import { sendPush } from "@/lib/push";
// The brief file itself, not the profile index (which pulls in resume parsing).
import { buildBrief } from "@/modules/profile/brief";
import { dailySetOn, ensureDailySet } from "./daily";
import { fitOn, fitStats } from "./fit";
import { listFeed, parseFeedFilters } from "./match";

const ACTIVE_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

/**
 * After each ingest the worker builds the default feed of every user active in the last ACTIVE_DAYS (a swipe, an
 * application or a profile change) and of every user with browser push on, so the model's verdicts on the new jobs are
 * cached (semantic.ts judgeJobs, or fit.ts with RELEVANCE_FIT) and the next feed only reads them. Then the retention hook: a user with push on gets
 * one message when their feed has Strong or Good matches first seen since their last one ("3 new jobs for you").
 * Each user's candidate brief (P5) is rebuilt first. One user at a time; a failure for one user does not stop the others.
 */
export async function warmFeeds() {
  const since = new Date(Date.now() - ACTIVE_DAYS * DAY);
  // Never a guest (D5a, docs/journey/TDD.md 4.9): its feed is built once by guest-warm, with its own cap.
  const rows = await db.$queryRaw<Array<{ userId: string }>>`
    SELECT active."userId" FROM (
      SELECT "userId" FROM "Swipe" WHERE "createdAt" >= ${since}
      UNION SELECT "userId" FROM "Application" WHERE "createdAt" >= ${since}
      UNION SELECT "userId" FROM "Profile" WHERE "updatedAt" >= ${since}
      UNION SELECT "userId" FROM "PushSubscription"
    ) active JOIN "User" u ON u."id" = active."userId" WHERE u."createdVia" <> 'guest'`;
  let warmed = 0;
  let alerted = 0;
  const before = { ...fitStats };
  for (const { userId } of rows) {
    const result = await warmUser(userId);
    if (result.warmed) warmed += 1;
    if (result.alerted) alerted += 1;
  }
  // The fit path's line (TDD 4.7): verdicts made and read this run, the ones without a checked requirement line, the "no"s.
  if (fitOn()) {
    const d = (key: keyof typeof fitStats) => fitStats[key] - before[key];
    console.log(`fit judged=${d("judged")} cached=${d("cached")} evidence_missed=${d("evidenceMissed")} no=${d("no")} failed=${d("failed")} unread=${d("unread")}`);
  }
  return { active: rows.length, warmed, alerted };
}

/**
 * One user's feed (Y15 extracted it from warmFeeds, which calls it for every active user): the brief, the default feed with
 * the model's verdicts cached, and today's set (or, with the set off, the "new matches" push). The chat's onboarding runs
 * it for a new user the moment their tracks are saved (whatsapp-warm), so the first card is ready at the end.
 */
export type WarmOptions = {
  /** D5a: the most jobs judged for this user (a guest's `guest_fit_jobs`); the cards beyond show without verdicts. */
  judgeCap?: number;
  /** D5a: a guest gets no "new matches" push (it has no subscription anyway). */
  guest?: boolean;
};

export async function warmUser(userId: string, options: WarmOptions = {}): Promise<{ warmed: boolean; alerted: boolean }> {
  try {
    await buildBrief(userId);
  } catch (error) {
    console.error(`brief …${userId.slice(-6)}: ${error instanceof Error ? error.message.slice(0, 80) : "failed"}`);
  }
  try {
    const feed = await listFeed(userId, parseFeedFilters({}), "new", { warm: true, ...(options.judgeCap !== undefined ? { judgeCap: options.judgeCap } : {}) });
    // The daily set (P7) from the feed just built (cached), when the day turned or its basis changed. While the set is
    // on, its one morning push (daily.ts pushDailySets) replaces the "new matches" alert.
    if (dailySetOn()) {
      await ensureDailySet(userId);
      return { warmed: true, alerted: false };
    }
    if (options.guest) return { warmed: true, alerted: false };
    return { warmed: true, alerted: await alertNewMatches(userId, feed) };
  } catch (error) {
    console.error(`warm feed …${userId.slice(-6)}: ${error instanceof Error ? error.message.slice(0, 80) : "failed"}`);
    return { warmed: false, alerted: false };
  }
}

/** One push for the Strong and Good jobs first seen since the user's last alert (or the last day); true when sent. */
export async function alertNewMatches(userId: string, feed: Awaited<ReturnType<typeof listFeed>>) {
  const [user, subscriptions] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { matchesAlertedAt: true } }),
    db.pushSubscription.count({ where: { userId } }),
  ]);
  if (!user || subscriptions === 0) return false;
  const after = user.matchesAlertedAt ?? new Date(Date.now() - DAY);
  const good = feed.filter((job) => job.tier === "strong" || job.tier === "good");
  if (good.length === 0) return false;
  const seen = await db.job.findMany({ where: { id: { in: good.map((job) => job.id) }, firstSeenAt: { gt: after } }, select: { id: true, firstSeenAt: true } });
  if (seen.length === 0) return false;
  const fresh = new Set(seen.map((job) => job.id));
  const jobs = good.filter((job) => fresh.has(job.id));
  const names = jobs.slice(0, 2).map((job) => `${job.title} at ${job.company}`);
  const more = jobs.length - names.length;
  const sent = await sendPush(userId, {
    title: jobs.length === 1 ? "A new job matches your resume" : `${jobs.length} new jobs match your resume`,
    body: `${names.join("; ")}${more > 0 ? ` and ${more} more` : ""}`,
    url: "/feed",
    tag: "new-matches",
  });
  if (sent === 0) return false;
  const newest = seen.reduce((latest, job) => (job.firstSeenAt > latest ? job.firstSeenAt : latest), after);
  await db.user.update({ where: { id: userId }, data: { matchesAlertedAt: newest } });
  return true;
}
