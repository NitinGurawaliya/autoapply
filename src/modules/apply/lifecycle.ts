import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { cachedFeedScore, dropFromFeed } from "@/lib/feed-cache";
import { APPLY_QUEUES, enqueueApply } from "@/lib/queue";
import { check, historyFor, loadRules, writeEvent } from "@/modules/governance";
import { APPLY_BOARDS, bandMiss, candidateShows, requiredYears, fitJobs, fitOn, jobSimilarity, judgeJobs, profileVector, readingGateOn, scoreJob, tracksOf } from "@/modules/jobs";
import { briefOf } from "@/modules/profile/brief";
import { planOf, proPlanOn } from "@/modules/billing";
import { lastRunMaySendTwice } from "./outcome";
import { swipeRefusal } from "./sites/gate";
import { trackSubmitted } from "@/lib/funnel";

export const CANCELLABLE = ["queued", "inspecting", "filling", "needs_input"];
export const RETRYABLE = ["failed", "cancelled"];

type ScoredProfile = { id: string; userId: string; currentTitle: string | null; skills: unknown; experience: unknown; education: unknown; tracks: string[]; yearsExperience: number | null; embeddedFrom: string | null; resumeText?: string | null; avoid?: string[]; showNearby?: boolean };
type ScoredJob = { id: string; title: string; description: string; contentHash: string | null; country: string; remoteType: string; experienceMin: number | null; track: string | null; seniority?: string | null; skills?: string[]; skillsRequired?: string[]; skillsHash?: string | null; source: string; roleFamily?: string | null; kind?: string | null; flags?: string[]; readingCurrent?: boolean };

/**
 * The match score the swipe-time rules use: the score this user's feed showed on the card when the feed is still
 * cached (lib/feed-cache.ts), so the card and the swipe agree; else worked out here the way the feed does it.
 */
async function swipeScore(userId: string, profile: ScoredProfile, job: ScoredJob, seen = cachedFeedScore(userId, job.id)) {
  return seen ?? candidateScore(profile, job);
}

/** The match score worked out for one job: the same for a first swipe and for a retry, from the feed's stored features. */
/** A posting older than max_job_age_days (rules.json) is not sent: usually filled by then (18 Dec, leak 4). */
export function tooOld(postedAt: Date, now = Date.now()) {
  return now - postedAt.getTime() > loadRules().max_job_age_days * 24 * 60 * 60 * 1000;
}

/**
 * The feed's years and level gate (match.ts bandMiss), checked again at the swipe: a job reached from search, a company
 * page or a shared link skipped it (18 Dec, leak 5: Nitin, 1 year, was sent to jobs asking 3+). Unknown years pass.
 */
export function experienceGap(job: { title: string; description: string | null; experienceMin: number | null; seniority: string | null }, years: number | null) {
  return years != null && bandMiss({ requiredYears: job.experienceMin ?? requiredYears(job.title, job.description ?? ""), seniority: job.seniority }, years) != null;
}

export async function candidateScore(profile: ScoredProfile, job: ScoredJob) {
  const similarity = await jobSimilarity(job.id, await profileVector(profile));
  // The verdict the feed got for this job (cached), so a card the feed showed passes the same check. The fit path (P6)
  // judges a job the feed never judged alone, without the user's build lease.
  const judgement = similarity == null ? null : fitOn() ? await fitOf(profile, job.id) : (await judgeJobs(profile, [job])).get(job.id) ?? null;
  return scoreJob({ ...job, similarity, judgement }, {
    currentTitle: profile.currentTitle,
    skills: Array.isArray(profile.skills) ? profile.skills.filter((item): item is string => typeof item === "string") : [],
    yearsExperience: profile.yearsExperience,
    preferredLocations: [],
    tracks: tracksOf(profile),
    // The skills the card counted (profile skills and resume), so the swipe scores the job as the feed did (Phase N).
    shows: candidateShows(profile),
    // The one gate without its field part (Phase P, P3): this check cannot know the Track filter the card was shown
    // under, so it enforces non-tech, gig, task, paid task and the profile's "Never show me" (P4) only.
  }, readingGateOn() ? { job, tracks: null, avoid: profile.avoid ?? [], field: false } : undefined).score;
}

async function fitOf(profile: ScoredProfile, jobId: string) {
  const brief = briefOf({ ...profile, showNearby: profile.showNearby ?? false });
  const verdicts = await fitJobs({ userId: profile.userId, profileId: profile.id, brief, shows: candidateShows(profile), years: profile.yearsExperience }, [jobId], { lease: false });
  return verdicts.get(jobId) ?? null;
}

export function boardSupported(source: string) {
  return source === "mock" || (APPLY_BOARDS as readonly string[]).includes(source);
}

/** Stop an application the user owns: it stops within a few seconds even if a browser is open. */
export async function cancelApplication(applicationId: string, userId: string) {
  const marked = await db.application.updateMany({
    where: { id: applicationId, userId, status: { in: CANCELLABLE } },
    data: { status: "cancelled", error: "Cancelled by you", pendingQuestions: [], verificationCode: null },
  });
  if (marked.count === 0) {
    const exists = await db.application.findFirst({ where: { id: applicationId, userId }, select: { id: true } });
    return exists ? ("not_cancellable" as const) : ("not_found" as const);
  }
  // The three are independent once the row says cancelled: together, one round trip instead of three (e2e verify, 18 Nov).
  await Promise.all([
    db.$executeRaw`
      UPDATE pgboss.job SET state = 'cancelled', completed_on = now()
      WHERE name = ANY(${APPLY_QUEUES}) AND state IN ('created', 'retry', 'active') AND data->>'applicationId' = ${applicationId}`,
    db.$executeRaw`DELETE FROM "SubmitLock" WHERE "holderId" = ${applicationId}`,
    writeEvent(applicationId, "cancel", "Cancelled by you"),
  ]);
  return "cancelled" as const;
}

export type RetryResult =
  | { ok: true }
  | { ok: false; reason: "not_found" | "not_retryable" | "queue_failed" }
  | { ok: false; reason: "blocked"; rule: string };

/** Run a failed or cancelled application again, after the same rules a new swipe has to pass. */
export async function retryApplication(applicationId: string, userId: string): Promise<RetryResult> {
  const application = await db.application.findFirst({ where: { id: applicationId, userId } });
  if (!application) return { ok: false, reason: "not_found" };
  if (!RETRYABLE.includes(application.status)) return { ok: false, reason: "not_retryable" };
  // Cancelled after its Submit may have gone out (the worker died before it could record so): ask the user instead of
  // running it again, which could send a second application.
  if (application.status === "cancelled") {
    const events = await db.applicationEvent.findMany({ where: { applicationId }, select: { type: true, rule: true, createdAt: true } });
    if (lastRunMaySendTwice(events)) {
      const message = "Cancelled after Submit was pressed, so it may have been sent. Check your email.";
      const moved = await db.application.updateMany({ where: { id: applicationId, userId, status: "cancelled" }, data: { status: "pending_verification", error: message } });
      if (moved.count > 0) await writeEvent(applicationId, "verify", message);
      return { ok: false, reason: "not_retryable" };
    }
  }

  const [job, profile] = await Promise.all([
    db.job.findUnique({ where: { id: application.jobId } }),
    db.profile.findUnique({ where: { userId } }),
  ]);
  if (!job || !profile) return { ok: false, reason: "blocked", rule: "profile_required" };
  if (!profile.isTest && experienceGap(job, profile.yearsExperience)) return { ok: false, reason: "blocked", rule: "experience_gap" };
  if (job.closedAt) return { ok: false, reason: "blocked", rule: "job_closed" };
  if (!profile.isTest && tooOld(job.postedAt)) return { ok: false, reason: "blocked", rule: "job_too_old" };
  if (!boardSupported(job.source)) return { ok: false, reason: "blocked", rule: "board_not_supported" };
  const siteRefused = await swipeRefusal(userId, job);
  if (siteRefused) return { ok: false, reason: "blocked", rule: siteRefused.rule };

  // This application is failed or cancelled, so it does not count against itself in the history. Both reads at once.
  const [history, score] = await Promise.all([historyFor(userId, { title: job.title, companyId: job.companyId }), swipeScore(userId, profile, job)]);
  const decision = await check("swipe_right", {
    applicationId,
    profileExists: true,
    score,
    applicationsToday: history.applicationsToday,
    duplicateRole: history.duplicateRole,
    companyWeekCount: history.companyWeekCount,
    inFlight: history.inFlight,
  });
  if (!decision.ok) return { ok: false, reason: "blocked", rule: decision.rule ?? "blocked" };

  const claimed = await db.application.updateMany({
    where: { id: applicationId, userId, status: { in: RETRYABLE } },
    data: { status: "queued", error: null, attempt: 0, pendingQuestions: [], verificationCode: null, heartbeatAt: null },
  });
  if (claimed.count === 0) return { ok: false, reason: "not_retryable" };
  // The user's Retry starts afresh, also after a person handoff (lib/queue.ts withPerson).
  const queued = await enqueueApply(applicationId, 0, { person: false, job: { source: job.source, applyUrl: job.applyUrl } });
  if (!queued) {
    await db.application.update({ where: { id: applicationId }, data: { status: "failed", error: "Could not queue the retry" } });
    return { ok: false, reason: "queue_failed" };
  }
  await writeEvent(applicationId, "retry", "Retried by you");
  return { ok: true };
}

class QueueFull extends Error {}
/** Phase B (docs/payments/TDD.md 4.5): Free past its daily allowance. Refused before anything is recorded, like a full queue. */
class PlanLimit extends Error {}

/**
 * The user settles an application whose Submit may have gone out (status pending_verification, apply/outcome.ts): they
 * got the board's confirmation email (sent), or they did not (failed, so Retry is allowed). Nothing else leaves that
 * status, so a retry can never send a second application while the first may have arrived.
 */
export async function resolveVerification(applicationId: string, userId: string, sent: boolean) {
  // Sent at the moment the outcome became uncertain (the row's last change), not when the user answered: "sent today"
  // and the daily counts stay on the right day.
  const pending = await db.application.findFirst({ where: { id: applicationId, userId, status: "pending_verification" }, select: { updatedAt: true } });
  const updated = await db.application.updateMany({
    where: { id: applicationId, userId, status: "pending_verification" },
    data: sent ? { status: "submitted", submittedAt: pending?.updatedAt ?? new Date(), error: null } : { status: "failed", error: "You checked: it was not sent. Press Retry to apply again." },
  });
  if (updated.count === 0) {
    const exists = await db.application.findFirst({ where: { id: applicationId, userId }, select: { id: true } });
    return exists ? ("not_pending" as const) : ("not_found" as const);
  }
  if (sent) await trackSubmitted(applicationId);
  await writeEvent(
    applicationId,
    sent ? "submit" : "error",
    sent ? "Application submitted. Confirmation: you confirmed the board's email" : "You confirmed the application was not sent",
  );
  return sent ? ("submitted" as const) : ("failed" as const);
}

/** The caps "Apply to all" reads before it sends anything (the same numbers the swipe check refuses on). */
const CAP_RULES = new Set(["max_per_company_per_week", "max_applications_per_day", "max_in_flight", "free_plan_daily_limit"]);

export type ApplyAllResult = {
  /** The applications started, in the order sent (best first). */
  sent: string[];
  /** Jobs that fit but wait for room under a cap, and the cap. */
  held: number;
  heldBy: string | null;
  /** Jobs the swipe check refused for another reason (already applied, the same role, the score), or already decided. */
  skipped: number;
};

/**
 * Apply to all that fit (Phase X, X5, docs/feed/TDD.md 4.5): a right swipe on each job, best first, one at a time, each
 * through swipeRight and its every rule and event. The room under the caps (this employer this week, today, in flight) is
 * read first and only that many are sent, so a job over a cap is never swiped (a refusal inside swipeRight records the
 * swipe, and the job could not be applied to next week); the rest are held and said so. All the jobs are one employer's.
 */
export async function applyToAll(
  userId: string,
  jobIds: string[],
  enqueue: (applicationId: string, job: { source: string; applyUrl: string }) => Promise<string | null> = (applicationId, job) => enqueueApply(applicationId, 0, { job }),
): Promise<ApplyAllResult> {
  const none: ApplyAllResult = { sent: [], held: 0, heldBy: null, skipped: 0 };
  if (jobIds.length === 0) return none;
  const first = await db.job.findUnique({ where: { id: jobIds[0] }, select: { title: true, companyId: true } });
  if (!first) return { ...none, skipped: jobIds.length };
  const rules = loadRules();
  const history = await historyFor(userId, first);
  const caps = [
    { rule: "max_per_company_per_week", room: rules.max_per_company_per_week - history.companyWeekCount },
    { rule: "max_applications_per_day", room: rules.max_applications_per_day - history.applicationsToday },
    { rule: "max_in_flight", room: rules.max_in_flight_per_user - history.inFlight },
  ];
  // Phase B (TDD 4.5): Free sends what its daily allowance leaves; Pro has no plan cap.
  if (proPlanOn() && (await planOf(userId)).plan === "free") caps.push({ rule: "free_plan_daily_limit", room: rules.free_applies_per_day - history.applicationsToday });
  const tightest = caps.reduce((a, b) => (b.room < a.room ? b : a));
  const room = Math.max(0, tightest.room);
  const sent: string[] = [];
  let skipped = 0;
  let heldBy: string | null = null;
  let index = 0;
  while (index < jobIds.length && sent.length < room) {
    const result = await swipeRight(userId, jobIds[index], enqueue);
    if (result.ok) {
      sent.push(result.applicationId);
      index += 1;
      continue;
    }
    if (result.reason === "blocked" && CAP_RULES.has(result.rule)) {
      // Another tab or the deck took the room meanwhile. A full queue records nothing, so that job waits too.
      heldBy = result.rule;
      if (result.rule !== "max_in_flight" && result.rule !== "free_plan_daily_limit") {
        skipped += 1;
        index += 1;
      }
      break;
    }
    skipped += 1;
    index += 1;
  }
  const held = jobIds.length - index;
  return { sent, held, heldBy: held > 0 ? (heldBy ?? tightest.rule) : null, skipped };
}

export type SwipeResult =
  | { ok: true; applicationId: string }
  | { ok: false; reason: "not_found" | "already_swiped" | "profile_required" | "queue_failed" }
  | { ok: false; reason: "blocked"; rule: string; applicationId?: string };

/**
 * A right swipe: one place for every rule, so swiping fast on many jobs behaves the same as swiping on one.
 * A swipe refused because the queue is full is not recorded at all, so the job stays in the feed to swipe again later.
 */
export async function swipeRight(
  userId: string,
  jobId: string,
  enqueue: (applicationId: string, job: { source: string; applyUrl: string }) => Promise<string | null> = (applicationId, job) => enqueueApply(applicationId, 0, { job }),
): Promise<SwipeResult> {
  // The card's score, read before this swipe takes it out of the cached feed (dropFromFeed below).
  const seen = cachedFeedScore(userId, jobId);
  // Each read is a round trip of 0.3-0.45 s to the database (1 Nov), so the two independent ones go together. A job
  // already swiped is not looked up first: the swipe's unique key refuses it in the transaction (P2002 below).
  // The plan (Phase B, TDD 4.5) is read with them; a payment landing during this swipe is seen on the next one.
  const [job, profile, plan] = await Promise.all([
    db.job.findUnique({ where: { id: jobId } }),
    db.profile.findUnique({ where: { userId } }),
    proPlanOn() ? planOf(userId).then((p) => p.plan) : Promise.resolve(undefined),
  ]);
  if (!job) return { ok: false, reason: "not_found" };
  if (!profile) return { ok: false, reason: "profile_required" };
  if (!profile.isTest && experienceGap(job, profile.yearsExperience)) return { ok: false, reason: "blocked", rule: "experience_gap" };
  if (job.closedAt) return { ok: false, reason: "blocked", rule: "job_closed" };
  if (!profile.isTest && tooOld(job.postedAt)) return { ok: false, reason: "blocked", rule: "job_too_old" };
  if (!boardSupported(job.source)) return { ok: false, reason: "blocked", rule: "board_not_supported" };
  // Free past its allowance is said before any board's own limit (owner, 10 Dec: a Naukri swipe showed "That's all on
  // Naukri for today" instead of the paywall). Read again under the lock below, where a burst of swipes is decided.
  if (plan === "free") {
    const today = await historyFor(userId, { title: job.title, companyId: job.companyId });
    if (today.applicationsToday >= loadRules().free_applies_per_day) return { ok: false, reason: "blocked", rule: "free_plan_daily_limit" };
  }
  // A job on a site the user signs in to (Naukri): their account usable and today's applies there under the cap. Refused
  // before anything is recorded, so the job stays in the feed (sites/gate.ts).
  const siteRefused = await swipeRefusal(userId, job);
  if (siteRefused) return { ok: false, reason: "blocked", rule: siteRefused.rule };

  // Started now and awaited after the transaction, so its reads (and the model, for a job the feed never judged) run
  // while the swipe is saved. Wasted only when the swipe ends as already swiped or a full queue; a failure here is
  // still thrown where it is awaited, as before.
  const scoring = swipeScore(userId, profile, job, seen);
  scoring.catch(() => undefined);

  let application;
  let history;
  try {
    ({ application, history } = await db.$transaction(async (tx) => {
      // Many swipes at once must not each see room under a limit: one at a time per person, and every count the rules
      // use (queue, today's total, this company this week, duplicate role) is read under the lock, so a burst of
      // swipes cannot pass the daily or company cap together.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
      const counts = await historyFor(userId, { title: job.title, companyId: job.companyId }, new Date(), tx);
      const rules = loadRules();
      if (counts.inFlight >= rules.max_in_flight_per_user) throw new QueueFull();
      // Free past its allowance: nothing recorded, so the job stays in the feed to send after an upgrade.
      if (plan === "free" && counts.applicationsToday >= rules.free_applies_per_day) throw new PlanLimit();
      // A job the user skipped and now applies to (the "jobs you skipped" view): the left swipe becomes this right
      // swipe. Anything else is a new swipe; a second right swipe on the same job hits the unique key (P2002).
      const turned = await tx.swipe.updateMany({ where: { userId, jobId, direction: "left" }, data: { direction: "right", createdAt: new Date() } });
      if (turned.count === 0) await tx.swipe.create({ data: { userId, jobId, direction: "right" } });
      const created = await tx.application.create({ data: { userId, jobId, status: "queued", fields: [], pendingQuestions: [] } });
      return { application: created, history: counts };
    }, { maxWait: 60000, timeout: 60000 }));
    // The swiped job leaves the feed; a cached feed must not show it again (lib/feed-cache.ts).
    dropFromFeed(userId, jobId);
  } catch (error) {
    if (error instanceof QueueFull) return { ok: false, reason: "blocked", rule: "max_in_flight" };
    if (error instanceof PlanLimit) return { ok: false, reason: "blocked", rule: "free_plan_daily_limit" };
    // Two swipes on the same job at once: the unique key lets exactly one through. Anything else is a real error.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { ok: false, reason: "already_swiped" };
    throw error;
  }

  const decision = await check("swipe_right", {
    applicationId: application.id,
    profileExists: true,
    score: await scoring,
    applicationsToday: history.applicationsToday,
    duplicateRole: history.duplicateRole,
    companyWeekCount: history.companyWeekCount,
    inFlight: history.inFlight,
    plan,
  });
  if (!decision.ok) {
    await db.application.update({ where: { id: application.id }, data: { status: "blocked", error: decision.rule } });
    return { ok: false, reason: "blocked", rule: decision.rule ?? "blocked", applicationId: application.id };
  }
  const queued = await enqueue(application.id, { source: job.source, applyUrl: job.applyUrl });
  if (!queued) {
    await db.application.update({ where: { id: application.id }, data: { status: "failed", error: "Could not queue the application" } });
    return { ok: false, reason: "queue_failed" };
  }
  return { ok: true, applicationId: application.id };
}
