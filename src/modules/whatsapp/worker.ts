import { db } from "@/lib/db";
import { dropFromFeed, forgetFeed } from "@/lib/feed-cache";
import { jobPath } from "@/lib/job-slug";
import { rateLimit } from "@/lib/rate-limit";
import { shareLinksEnabled } from "@/lib/share-gate";
import { track } from "@/lib/funnel";
import { swipeRight } from "@/modules/apply/lifecycle";
import { dailyView, releaseMore } from "@/modules/jobs";
import { trackOf } from "@/modules/jobs/gate";
import { learnFromSwipes } from "@/modules/profile";
import { handleLinkedMessage } from "./chat";
import type { ConversationDeps } from "./conversation";
import { handleInbound } from "./inbound";
import { runNudge } from "./nudge";
import { appBase } from "./state";
import { prismaStore } from "./store";
import type { InboundMessage } from "./webhook";
import { whatsappClient } from "./index";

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
};

/** The worker's step for one inbound message: the link flow and the stranger reply (inbound.ts), and for a linked user the conversation. */
export function handleInboundMessage(message: InboundMessage) {
  return handleInbound(message, {
    store: prismaStore,
    client: whatsappClient,
    allow: async (key, max, windowSeconds) => (await rateLimit(key, max, windowSeconds)).ok,
    onLinked: (link, inbound) =>
      handleLinkedMessage(link, inbound, {
        store: prismaStore,
        client: whatsappClient,
        conversation,
        track: (note, userId) => track(note.step, { jobId: note.jobId, visitorId: null, userId, detail: note.detail }).then(() => undefined),
        warn: (what) => console.warn(`whatsapp chat: ${what}`),
      }),
    warn: (what) => console.warn(`whatsapp inbound: ${what}`),
  });
}

/** The cron's step: today's plan for everyone, and the morning digest where it is due. */
export function nudgeNow() {
  return runNudge({
    store: prismaStore,
    client: whatsappClient,
    loadView: (userId) => dailyView(userId),
    track: (step, context) => track(step, { jobId: context.jobId, visitorId: null, userId: context.userId, detail: context.detail }).then(() => undefined),
    warn: (what) => console.warn(`whatsapp nudge: ${what}`),
  });
}
