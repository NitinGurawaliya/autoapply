import { db } from "@/lib/db";
import { callJson } from "@/lib/llm";
import { dropFromFeed, forgetFeed } from "@/lib/feed-cache";
import { jobPath } from "@/lib/job-slug";
import { enqueuePrescan, enqueueWhatsAppInbound, enqueueWhatsAppResume, enqueueWhatsAppWarm, withPerson } from "@/lib/queue";
import { rateLimit } from "@/lib/rate-limit";
import { shareLinksEnabled } from "@/lib/share-gate";
import { track } from "@/lib/funnel";
import { submitAnswers, upsert as upsertAnswer } from "@/modules/answers";
import { swipeRight } from "@/modules/apply/lifecycle";
import { dailyUsage, loadRules, whatsappRules } from "@/modules/governance";
import { dailyView, rankedFeed, releaseMore, warmUser } from "@/modules/jobs";
import { hasSetToday } from "@/modules/jobs/daily";
import { trackOf } from "@/modules/jobs/gate";
import { tracksOf } from "@/modules/jobs/functions";
import { realEmail } from "@/lib/placeholder-email";
import { ingestResume, learnFromSwipes } from "@/modules/profile";
import type { AgentDeps } from "./agent";
import type { ApplicationRow, FactsDeps } from "./agent-context";
import { agentOutputSchema } from "./agent-prompt";
import { CODE_KEY, pendingFrom } from "./cards";
import { handleLinkedMessage } from "./chat";
import type { AskDeps, AskInfo, ConversationDeps } from "./conversation";
import { handleInbound } from "./inbound";
import { runNudge } from "./nudge";
import { inOnboarding, onboardEvent, remindIfDue, startOrContinue, type OnboardDeps } from "./onboard";
import { deliver, type OutboxMessage } from "./outbox";
import { readWhatsAppResume, resumeEventReply, type InternalEvent, type ResumeJob } from "./resume";
import { localDay, zonedInstant } from "./schedule";
import { appBase, phoneKey, readState, whatsappOnboardingEnabled } from "./state";
import { prismaStore, type LinkRow } from "./store";
import type { InboundMessage } from "./webhook";
import { chatSignInUrl, createPhoneUser, deletePhoneUser, phoneUserIsTest, updateSettings, whatsappClient } from "./index";

/**
 * Phase Y, Y3: the worker's side of the module, bound to Postgres, the apply lifecycle and the feed. Only the worker's
 * handlers import this file: it reaches `@/modules/apply/lifecycle` (as `src/app/api/swipes/route.ts` does for the web),
 * so the web routes keep to `./index`. Never import `@/modules/apply` itself: that loads the browser.
 */

/** What the swipe taught the feed (P8, as the swipes route's `learn`): read after the swipe, never a failure for the user. */
function learn(userId: string) {
  void learnFromSwipes(userId)
    .then(({ changed }) => {
      if (changed) forgetFeed(userId);
    })
    .catch(() => undefined);
}

/** The page of one application in the app. */
const applicationLink = (applicationId: string) => `${appBase()}/applications/${applicationId}`;

/** An application waiting on the user, with its job's names; null when it no longer waits or has nothing the chat can read. */
async function askInfo(application: { id: string; jobId: string; pendingQuestions: unknown }): Promise<AskInfo | null> {
  const questions = pendingFrom(application.pendingQuestions);
  if (questions.length === 0) return null;
  const job = await db.job.findUnique({ where: { id: application.jobId }, select: { title: true, company: { select: { name: true } } } });
  return { applicationId: application.id, company: job?.company.name ?? "The company", title: job?.title ?? "this role", questions, link: applicationLink(application.id) };
}

const waitingSelect = { id: true, jobId: true, pendingQuestions: true } as const;

/** Y4 (TDD 4.4 ask): the questions of paused applications, saved through the answers route's own function. */
const asks: AskDeps = {
  async load(userId, applicationId) {
    const application = await db.application.findFirst({ where: { id: applicationId, userId, status: "needs_input" }, select: waitingSelect });
    return application ? askInfo(application) : null;
  },
  async next(userId, except) {
    const waiting = await db.application.findMany({ where: { userId, status: "needs_input", id: { notIn: except } }, orderBy: { updatedAt: "asc" }, select: waitingSelect, take: 5 });
    for (const application of waiting) {
      const info = await askInfo(application);
      if (info) return info;
    }
    return null;
  },
  async save(input) {
    try {
      const result = await submitAnswers({
        userId: input.userId,
        applicationId: input.applicationId,
        answers: input.answer === undefined ? [] : [{ key: input.key, answer: input.answer.slice(0, 2000), question: input.question.slice(0, 1000) }],
        via: "whatsapp",
        resume: input.last,
        releaseKeys: input.releaseKeys,
      });
      if (result.ok) return "ok";
      return result.status === 404 || result.status === 409 ? "not_waiting" : "failed";
    } catch {
      return "failed";
    }
  },
  isSensitive: (key) => loadRules().sensitive_keys_never_ai.includes(key),
};

const conversation: ConversationDeps = {
  now: () => new Date(),
  loadView: (userId) => dailyView(userId),
  async releaseMore(userId, from) {
    return (await releaseMore(userId, from)).view;
  },
  async apply(userId, jobId) {
    const result = await swipeRight(userId, jobId);
    if (result.ok) learn(userId);
    return result;
  },
  /** The left-swipe path of POST /api/swipes, line for line: the job's family now, the feed cache dropped, then the learning. */
  async skip(userId, jobId) {
    const job = await db.job.findUnique({ where: { id: jobId }, select: { source: true, title: true, track: true, roleFamily: true, readingCurrent: true } });
    if (!job) return "not_found";
    try {
      await db.swipe.create({ data: { userId, jobId, direction: "left", family: trackOf(job) } });
      dropFromFeed(userId, jobId);
    } catch {
      return "already_swiped";
    }
    learn(userId);
    return "ok";
  },
  async describeJob(jobId) {
    const job = await db.job.findUnique({ where: { id: jobId }, select: { id: true, title: true, company: { select: { name: true } } } });
    return job ? { id: job.id, title: job.title, company: job.company.name } : null;
  },
  /** The public job page (Phase U) while share links are on; with them off (production until the phone check) the app's feed. */
  jobUrl: (job) => (shareLinksEnabled() ? `${appBase()}${jobPath({ id: job.id, title: job.title, company: { name: job.company } })}` : `${appBase()}/feed`),
  asks,
};

/** In flight against max_in_flight_per_user (modules/governance history.ts IN_FLIGHT). */
const IN_FLIGHT = ["queued", "inspecting", "filling"];

/** Y6 (TDD 4.14 Facts): what the agent may speak from, read fresh per message. First name only, no contact data. */
const facts: FactsDeps = {
  async firstName(userId) {
    const user = await db.user.findUnique({ where: { id: userId }, select: { name: true } });
    return user?.name?.trim().split(/\s+/)[0] ?? null;
  },
  async freshJob(userId, jobId) {
    const [{ jobs }, swiped] = await Promise.all([rankedFeed(userId), db.swipe.findFirst({ where: { userId, jobId }, select: { id: true } })]);
    return swiped ? null : (jobs.find((job) => job.id === jobId) ?? null);
  },
  async applications(userId, limit) {
    const rows = await db.application.findMany({
      where: { userId },
      orderBy: { updatedAt: "desc" },
      take: limit,
      select: { id: true, jobId: true, status: true, error: true, updatedAt: true, pendingQuestions: true },
    });
    const jobs = await db.job.findMany({ where: { id: { in: rows.map((row) => row.jobId) } }, select: { id: true, title: true, company: { select: { name: true } } } });
    const byId = new Map(jobs.map((job) => [job.id, job]));
    return rows.map((row): ApplicationRow => ({
      id: row.id,
      company: byId.get(row.jobId)?.company.name ?? "the company",
      title: byId.get(row.jobId)?.title ?? "this role",
      status: row.status,
      error: row.error,
      waitingFor: row.status === "needs_input" ? (pendingFrom(row.pendingQuestions).some((q) => q.key === CODE_KEY) ? "code" : "answers") : null,
      updatedAt: row.updatedAt,
    }));
  },
  async counts(userId, now, timezone) {
    const today = zonedInstant(localDay(now, timezone), "00:00", timezone);
    const yesterday = new Date(today.getTime() - 24 * 3600_000);
    const day = async (from: Date, to: Date) => {
      const [started, sent] = await Promise.all([
        db.application.count({ where: { userId, createdAt: { gte: from, lt: to }, status: { not: "blocked" } } }),
        db.application.count({ where: { userId, status: "submitted", submittedAt: { gte: from, lt: to } } }),
      ]);
      return { started, sent };
    };
    const [todayCounts, yesterdayCounts, needYou] = await Promise.all([day(today, now), day(yesterday, today), db.application.count({ where: { userId, status: "needs_input" } })]);
    return { today: todayCounts, yesterday: yesterdayCounts, needYou };
  },
  async limits(userId) {
    const rules = loadRules();
    const [usedToday, inFlight] = await Promise.all([dailyUsage(userId), db.application.count({ where: { userId, status: { in: IN_FLIGHT } } })]);
    return { appliesLeftToday: Math.max(0, rules.max_applications_per_day - usedToday), inFlight, maxInFlight: rules.max_in_flight_per_user };
  },
};

/** Y6: the conversational agent bound to Vertex (lib/llm.ts callJson; never cached: every reply is for this moment). */
const agent: AgentDeps = {
  model: (system, user, { timeoutMs }) => callJson(agentOutputSchema, system, user, { timeoutMs, tries: 1, reasoning: "low" }),
  facts,
  async allowModelCall(userId) {
    const max = whatsappRules().modelCallsPerDay;
    if (max <= 0) return false;
    return (await rateLimit(`whatsapp-agent:${userId}`, max, 24 * 3600)).ok;
  },
  updateSettings: (userId, patch) => updateSettings(userId, patch),
  get maxDropsPerDay() {
    return whatsappRules().dropsPerDay;
  },
  warn: (what) => console.warn(`whatsapp agent: ${what}`),
};

/** Y4: one `whatsapp-send` job (outbox.ts): a question or a result for a linked user. */
export function deliverNow(userId: string, message: OutboxMessage) {
  return deliver(userId, message, {
    store: prismaStore,
    client: whatsappClient,
    loadAsk: (owner, applicationId) => asks.load(owner, applicationId),
    async loadResult(owner, applicationId) {
      const application = await db.application.findFirst({ where: { id: applicationId, userId: owner }, select: { status: true, error: true, jobId: true } });
      if (!application) return null;
      const [job, events] = await Promise.all([
        db.job.findUnique({ where: { id: application.jobId }, select: { title: true, company: { select: { name: true } } } }),
        application.status === "queued"
          ? db.applicationEvent.findMany({ where: { applicationId, type: { in: ["ask_user", "retry"] } }, select: { type: true, message: true, createdAt: true } })
          : Promise.resolve([]),
      ]);
      return { status: application.status, error: application.error, company: job?.company.name ?? "the company", title: job?.title ?? "this role", withPerson: withPerson(events), link: applicationLink(applicationId) };
    },
  });
}

/** A send that failed for good (TDD 4.10): the row says so; the run and the app are untouched. */
export function recordFailedSend(userId: string, message: OutboxMessage, error: string) {
  return prismaStore.recordFailedSend({ userId, kind: message.type, applicationId: message.applicationId, error });
}

/**
 * Y14 (docs/whatsapp-onboarding/TDD.md 4.4, 4.5 S1): the onboarding bound to Postgres; undefined unless
 * WHATSAPP_ONBOARDING=1, so a stranger still gets the one line a day and a linked user the chat as before.
 */
function onboardDeps(): OnboardDeps | undefined {
  if (!whatsappOnboardingEnabled()) return undefined;
  const pace = whatsappRules();
  return {
    store: prismaStore,
    client: whatsappClient,
    async facts(userId) {
      const [profile, user, answers] = await Promise.all([
        db.profile.findUnique({ where: { userId }, select: { resumeKey: true, email: true, tracks: true, country: true, fullName: true, currentTitle: true, skills: true, experience: true, yearsExperience: true } }),
        db.user.findUnique({ where: { id: userId }, select: { name: true } }),
        db.answer.findMany({ where: { userId, source: "user" }, select: { key: true, answer: true } }),
      ]);
      const name = (profile?.fullName || user?.name || "").trim().split(/\s+/)[0] || null;
      return {
        hasResume: Boolean(profile?.resumeKey),
        email: realEmail(profile?.email),
        tracks: profile?.tracks ?? [],
        suggestedTracks: profile ? tracksOf({ tracks: null, currentTitle: profile.currentTitle, skills: profile.skills, experience: profile.experience }).slice(0, 3) : [],
        country: profile?.country ?? null,
        firstName: name,
        answers: Object.fromEntries(answers.map((row) => [row.key, row.answer])),
        // Y18: for the "what we found" message.
        role: profile?.currentTitle ?? null,
        years: profile?.yearsExperience ?? null,
        skills: Array.isArray(profile?.skills) ? profile.skills.filter((skill): skill is string => typeof skill === "string") : [],
      };
    },
    // Y18: open jobs posted in the last 30 days with these tracks, in India; another home country gets no count.
    async fitCount(userId, tracks) {
      const profile = await db.profile.findUnique({ where: { userId }, select: { country: true } });
      const home = profile?.country?.trim().toLowerCase();
      if (home && home !== "india" && home !== "in") return null;
      return db.job.count({ where: { closedAt: null, country: "IN", track: { in: tracks }, postedAt: { gt: new Date(Date.now() - 30 * 24 * 3600_000) } } });
    },
    saveAnswer: async (userId, key, question, answer) => void (await upsertAnswer(userId, { key, question, answer, source: "user" })),
    async saveEmail(userId, email) {
      await db.profile.update({ where: { userId }, data: { email } });
      await upsertAnswer(userId, { key: "email", question: "Email", answer: email, source: "user" });
    },
    // The same write as the confirm screen's (api/profile): the tracks, the feed forgotten, built again in the worker.
    async saveTracks(userId, tracks) {
      await db.profile.update({ where: { userId }, data: { tracks } });
      forgetFeed(userId);
      await enqueuePrescan(userId, "profile").catch(() => undefined);
    },
    readResume: async (userId, mediaId, phone) => void (await enqueueWhatsAppResume({ userId, mediaId, group: phoneKey(phone), emailLater: true })),
    async createUser(phone, name) {
      const made = await createPhoneUser({ phone, name, source: "chat" });
      return made.ok ? made : { ok: false, reason: made.reason };
    },
    resetTestUser: async (userId) => (await deletePhoneUser(userId)) === "deleted",
    allow: async (key, max, windowSeconds) => (await rateLimit(key, max, windowSeconds)).ok,
    rules: { signupsPerDay: pace.signupsPerDay ?? 200, reminders: pace.onboardingReminders ?? 1, quietHours: pace.quietHours },
    // Y15: today's set read without building it; the build itself runs in whatsapp-warm.
    cards: {
      ready: (userId) => hasSetToday(userId),
      view: (userId) => conversation.loadView(userId),
      warm: async (userId, phone) => void (await enqueueWhatsAppWarm({ userId, group: phoneKey(phone) })),
    },
    track: (step, userId, detail) => track(step, { jobId: `onboard:${userId}`, visitorId: null, userId, detail }).then(() => undefined),
    warn: (what) => console.warn(`whatsapp onboard: ${what}`),
  };
}

/** The worker's step for one inbound message: the link flow and the stranger reply (inbound.ts), and for a linked user the conversation. */
export function handleInboundMessage(message: InboundMessage) {
  const onboard = onboardDeps();
  return handleInbound(message, {
    store: prismaStore,
    client: whatsappClient,
    allow: async (key, max, windowSeconds) => (await rateLimit(key, max, windowSeconds)).ok,
    onLinked: (link, inbound) =>
      handleLinkedMessage(link, inbound, {
        store: prismaStore,
        client: whatsappClient,
        conversation,
        agent,
        signInUrl: chatSignInUrl,
        // Y13 (TDD 4.5 S3): a linked user's Replace; the merge rules keep their own details and answers.
        readResume: async (userId, mediaId, phone) => void (await enqueueWhatsAppResume({ userId, mediaId, group: phoneKey(phone), emailLater: false })),
        onboard,
        track: (note, userId) => track(note.step, { jobId: note.jobId, visitorId: null, userId, detail: note.detail }).then(() => undefined),
        warn: (what) => console.warn(`whatsapp chat: ${what}`),
      }),
    ...(onboard ? { onStranger: (inbound: InboundMessage) => startOrContinue(inbound, onboard) as Promise<`onboard_${string}`> } : {}),
    warn: (what) => console.warn(`whatsapp inbound: ${what}`),
  });
}

/** Y13: one `whatsapp-resume` job (resume.ts): the bytes in memory, read by the profile's own pipeline, then the event. */
export function readResumeNow(job: ResumeJob) {
  return readWhatsAppResume(job, {
    download: (mediaId) => whatsappClient.downloadMedia(mediaId),
    ingest: (userId, bytes, options) => ingestResume(userId, bytes, options),
    nameOf: async (userId) => (await db.user.findUnique({ where: { id: userId }, select: { name: true } }))?.name ?? null,
    isTest: (userId) => phoneUserIsTest(userId),
    prescan: async (userId) => void (await enqueuePrescan(userId, "resume")),
    notify: async (event, group) => void (await enqueueWhatsAppInbound(event, group)),
  });
}

/** Y15: one `whatsapp-warm` job: the user's feed and today's set, then `feed_ready` in their inbound group. */
export async function warmNow(job: { userId: string; group: string }) {
  const result = await warmUser(job.userId);
  await enqueueWhatsAppInbound({ internal: "feed_ready", userId: job.userId }, job.group);
  return result.warmed ? "warmed" : "warm_failed";
}

/**
 * Y13: an internal event from the user's inbound group (TDD 4.2), for a linked user who is not onboarding: the resume's
 * outcome as one line. The user wrote moments ago, so the window is open. Returns the outcome word for the log line.
 */
export async function handleInternalEvent(event: InternalEvent): Promise<string> {
  const link = await prismaStore.findLinkByUser(event.userId);
  if (!link) return "internal_no_link";
  // Y14: a user onboarding hears the outcome as the conversation's next step (onboard.ts), stopped or not.
  const onboard = onboardDeps();
  const state = readState(link.state);
  if (onboard && (inOnboarding(state) || event.internal === "feed_ready")) return onboardEvent(link, event, onboard);
  if (event.internal === "feed_ready") return "internal_feed_ready_ignored";
  if (link.optedOutAt) return "internal_opted_out";
  try {
    await whatsappClient.sendText({ to: link.phone, userId: link.userId }, resumeEventReply(event));
    return event.internal;
  } catch {
    return `${event.internal}_not_sent`;
  }
}

/** The cron's step: today's plan for everyone, the morning digest where it is due, and new jobs as they come in (Y9). */
export function nudgeNow() {
  const onboard = onboardDeps();
  return runNudge({
    store: prismaStore,
    client: whatsappClient,
    pace: whatsappRules(),
    loadView: (userId) => dailyView(userId),
    async newestJobAt() {
      const newest = await db.job.aggregate({ _max: { firstSeenAt: true } });
      return newest._max.firstSeenAt;
    },
    // Y9 (TDD 4.15): the user's own ranked list (the app's ranking, uncut, best first), its jobs first seen after `since`, still
    // unswiped by the Swipe table (another process's swipe may not have reached this process's cached list). Every tier the
    // feed shows: on 3 Dec the owner's test account had only stretch fits, and strong-and-good-only sent it nothing.
    async loadFresh(userId, since) {
      const { jobs } = await rankedFeed(userId);
      const fits = jobs.filter((job) => job.isNew);
      if (fits.length === 0) return [];
      const ids = fits.map((job) => job.id);
      const [recent, swiped] = await Promise.all([
        db.job.findMany({ where: { id: { in: ids }, firstSeenAt: { gt: since } }, select: { id: true } }),
        db.swipe.findMany({ where: { userId, jobId: { in: ids } }, select: { jobId: true } }),
      ]);
      const keep = new Set(recent.map((row) => row.id));
      for (const row of swiped) keep.delete(row.jobId);
      return fits.filter((job) => keep.has(job.id));
    },
    // Y4 (TDD 4.7 item 4): the last day's results, for the free-form digest's "Yesterday" line.
    async yesterday(userId, now) {
      const [sent, needsYou] = await Promise.all([
        db.application.count({ where: { userId, status: "submitted", submittedAt: { gte: new Date(now.getTime() - 24 * 3600_000) } } }),
        db.application.count({ where: { userId, status: "needs_input" } }),
      ]);
      return { sent, needsYou };
    },
    track: (step, context) => track(step, { jobId: context.jobId, visitorId: null, userId: context.userId, detail: context.detail }).then(() => undefined),
    ...(onboard ? { remindOnboarding: (link: LinkRow, now: Date) => remindIfDue(link, onboard, now) } : {}),
    warn: (what) => console.warn(`whatsapp nudge: ${what}`),
  });
}
