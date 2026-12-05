import { WhatsAppSendError, type WhatsAppClient } from "./client";
import { digestParams, dropParams, jobCard } from "./cards";
import { DECK_IDLE_MS, type View } from "./conversation";
import { copy, DROP_TEMPLATE, MORNING_TEMPLATE } from "./copy";
import { dayStart, dropCheck, due, planFor } from "./schedule";
import { readState, SENT_JOBS_KEPT, type DayPlan } from "./state";
import type { LinkRow, Store } from "./store";
import type { WhatsAppStep } from "@/lib/funnel";
import type { WhatsAppPace } from "@/modules/governance/rules";

/**
 * Phase Y, Y3 (docs/whatsapp/TDD.md 4.6 items 1, 2, 4): the nudge, run every 5 minutes by the worker. For each user who has not
 * stopped: draw today's plan if it is missing, and when the morning is due send the digest: the template
 * `swipeapply_morning` ("Good morning. 12 jobs fit you today, 4 ready now." and a "Show me" button) when the 24-hour window is
 * closed, the same words as a free-form message with the button when it is open. A day with fewer than 2 jobs sends nothing.
 * Dependencies come in, so it is tested offline (scripts/whatsapp-test.ts). The template variables are two counts: no personal data.
 *
 * Y9 (TDD 4.15, owner 3 Dec: "the moment jobs come to site we send to user"): the drops are new jobs. When a job newer than
 * the user's last scan exists (`newestJobAt`, one query a tick) and `dropCheck` lets a drop go (not in the quiet hours,
 * under the day's drops and messages, the gap since the last outbound, not in ask mode, not after the back-off),
 * `loadFresh` reads the user's ranked fits first seen in the last day and the best one not dropped before goes out: the
 * plain card (Apply, Skip, More; one tap applies through `swipeRight`) while the 24-hour window is open, the template
 * `swipeapply_drop` (company, role, the fit; quick replies Apply and Skip with the card's own ids) when it is closed, at most
 * `templateDropsPerDay` a day. Nothing left to send marks the scan done; a job held back goes at a later tick. One sent
 * counts one more `ignored` until the user writes.
 */

export type NudgeDeps = {
  store: Store;
  client: Pick<WhatsAppClient, "sendTemplate" | "sendButtons">;
  /** `dailyView`: builds today's set when the warm pass has not, null when there is none. */
  loadView: (userId: string) => Promise<View | null>;
  /**
   * Y4 (TDD 4.7 item 4): results that waited for the morning, as counts (sent in the last 24 hours, waiting on the user now).
   * Only the free-form digest carries them: the template has its two approved variables and nothing more.
   */
  yesterday?: (userId: string, now: Date) => Promise<{ sent: number; needsYou: number }>;
  track: (step: WhatsAppStep, context: { userId: string; jobId: string; detail: string }) => Promise<void>;
  /** Y5: the `whatsapp_*` rules (modules/governance whatsappRules). Left out (Y3's tests), no drops are sent. */
  pace?: WhatsAppPace;
  /** Y9: the newest `Job.firstSeenAt` (null with no jobs); read once a tick. Left out, no drops are sent. */
  newestJobAt?: () => Promise<Date | null>;
  /** Y9: the user's ranked fits first seen after `since`, unswiped, best first (the same ranking as the app). */
  loadFresh?: (userId: string, since: Date) => Promise<View["jobs"]>;
  /** Y14: the onboarding reminder (onboard.ts remindIfDue), once, inside the window, outside quiet hours. */
  remindOnboarding?: (link: LinkRow, now: Date) => Promise<boolean>;
  now?: () => Date;
  warn?: (what: string) => void;
};

export type NudgeResult = { planned: number; digests: number; skipped: number; failed: number; drops: number; held: number; scanned: number };

const WINDOW_MS = 24 * 3600_000;
const MAX_TRIES = 3;
/** A job is new for this long after ingest first saw it: held back longer (the night, the day's cap), it is not dropped. */
export const FRESH_MS = 24 * 3600_000;
/** After Meta refuses a drop, drops to that user wait this long (3 Dec: 131037, the number's name not yet approved). */
export const DROP_RETRY_MS = 3600_000;

export async function runNudge(deps: NudgeDeps): Promise<NudgeResult> {
  const { store, client } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const result: NudgeResult = { planned: 0, digests: 0, skipped: 0, failed: 0, drops: 0, held: 0, scanned: 0 };
  const pace = deps.pace;
  // Y9: one query a tick; a user whose last scan saw this job already is not read again.
  const newest = pace && deps.newestJobAt && deps.loadFresh ? await deps.newestJobAt().catch(() => null) : null;

  async function sendDigest(link: LinkRow, total: number, ready: number): Promise<"free" | "template"> {
    const target = { to: link.phone, userId: link.userId };
    if (link.lastInboundAt && now.getTime() - link.lastInboundAt.getTime() < WINDOW_MS) {
      try {
        const counts = await deps.yesterday?.(link.userId, now).catch(() => null);
        const line = counts && counts.sent + counts.needsYou > 0 ? `\n${copy.yesterday(counts.sent, counts.needsYou)}` : "";
        await client.sendButtons(target, `${copy.digest(total, ready)}${line}`, [copy.showMe]);
        return "free";
      } catch (error) {
        // The window closed after all (our clock, theirs): the template is for exactly that.
        if (!(error instanceof WhatsAppSendError && error.kind === "window_closed")) throw error;
      }
    }
    await client.sendTemplate(target, MORNING_TEMPLATE, [...digestParams(total, ready)], [copy.showMe.id]);
    return "template";
  }

  /** Y9: the best new job not dropped before, when there is one and the pace allows it; else held for a later tick. */
  async function drop(link: LinkRow, plan: DayPlan, pace: WhatsAppPace, newest: Date) {
    if (plan.scannedAt && Date.parse(plan.scannedAt) >= newest.getTime()) return;
    if (plan.dropFailedAt && now.getTime() - Date.parse(plan.dropFailedAt) < DROP_RETRY_MS) {
      result.held += 1;
      return;
    }
    const outboundToday = await store.countOutboundSince(link.userId, dayStart(now, link.timezone));
    const open = Boolean(link.lastInboundAt && now.getTime() - link.lastInboundAt.getTime() < WINDOW_MS);
    // Held for a later tick: the pace, or the window closed with the day's paid templates used (then the job waits for the
    // user's next message or the morning set).
    if (!dropCheck({ plan, link, now, pace, outboundToday }).send || (!open && (plan.sentTemplates ?? 0) >= pace.templateDropsPerDay)) {
      result.held += 1;
      return;
    }

    const since = new Date(Math.max(now.getTime() - FRESH_MS, link.linkedAt.getTime()));
    const sentBefore = new Set(plan.sentJobs ?? []);
    const fresh = (await deps.loadFresh!(link.userId, since)).filter((job) => !sentBefore.has(job.id));
    result.scanned += 1;
    const job = fresh[0];
    if (!job) {
      await store.savePlan(link.userId, { ...plan, scannedAt: newest.toISOString() });
      return;
    }
    const remember = (jobs: string[]) => [...jobs, job.id].slice(-SENT_JOBS_KEPT);

    const target = { to: link.phone, userId: link.userId };
    let how: "free" | "template" | null = null;
    try {
      if (open) {
        try {
          const card = jobCard(job);
          await client.sendButtons(target, card.text, card.buttons, card.footer);
          how = "free";
        } catch (error) {
          if (!(error instanceof WhatsAppSendError && error.kind === "window_closed")) throw error;
        }
      }
      if (!how) {
        if ((plan.sentTemplates ?? 0) >= pace.templateDropsPerDay) {
          result.held += 1;
          return;
        }
        const card = jobCard(job);
        // The template's quick replies carry the card's own Apply and Skip ids: a tap hours later is about this job.
        await client.sendTemplate(target, DROP_TEMPLATE, [...dropParams(job)], [card.buttons[0].id, card.buttons[1].id]);
        how = "template";
      }
    } catch (error) {
      // Meta refused it (3 Dec: 131037 for every message, the number's name not yet approved): a failed outbound row says why,
      // the job stays unsent, and drops to this user wait an hour, so a refusal that lasts is not retried every tick.
      const why = error instanceof WhatsAppSendError ? `${error.kind}${error.code ? `:${error.code}` : ""}` : "error";
      await store.recordFailedSend({ userId: link.userId, kind: "drop", applicationId: null, error: why }).catch(() => undefined);
      await store.savePlan(link.userId, { ...plan, dropFailedAt: now.toISOString() });
      result.failed += 1;
      deps.warn?.(`drop_not_sent:${why}`);
      return;
    }
    const { dropFailedAt: _cleared, ...kept } = plan;
    void _cleared;
    await store.savePlan(link.userId, {
      ...kept,
      sentDrops: plan.sentDrops + 1,
      sentTemplates: (plan.sentTemplates ?? 0) + (how === "template" ? 1 : 0),
      sentJobs: remember(plan.sentJobs ?? []),
    });
    await store.bumpIgnored(link.userId);
    // The card on screen, so a typed "apply" means this job; only when nothing else is (a deck or a question in progress stays).
    const state = readState(link.state);
    const busy = state && state.mode !== "idle" && !(state.mode === "deck" && now.getTime() - Date.parse(state.updatedAt) > DECK_IDLE_MS);
    if (how === "free" && !busy) await store.saveState(link.userId, { mode: "deck", deck: { jobIds: [job.id], at: 0, shownAt: now.toISOString() }, updatedAt: now.toISOString() });
    result.drops += 1;
    await deps.track("whatsapp_drop", { userId: link.userId, jobId: job.id, detail: how }).catch(() => undefined);
  }

  for (const link of await store.listActiveLinks()) {
    try {
      if (deps.remindOnboarding) await deps.remindOnboarding(link, now).catch(() => deps.warn?.("onboard_reminder_failed"));
      const { plan, changed } = planFor(link, now);
      if (changed) {
        await store.savePlan(link.userId, plan);
        if (plan) result.planned += 1;
      }
      if (!plan) continue;
      if (due(plan, now) !== "morning") {
        if (pace && newest) await drop(link, plan, pace, newest);
        continue;
      }

      const view = await deps.loadView(link.userId);
      const total = view?.total ?? 0;
      const ready = view?.jobs.length ?? 0;
      // No empty message: under 2 jobs in the set (or none ready to show) the day gets no digest, and is not asked again.
      if (total < 2 || ready < 1) {
        await store.savePlan(link.userId, { ...plan, sentMorning: true });
        result.skipped += 1;
        continue;
      }
      try {
        const how = await sendDigest(link, total, ready);
        await store.savePlan(link.userId, { ...plan, sentMorning: true });
        result.digests += 1;
        await deps.track("whatsapp_digest", { userId: link.userId, jobId: `day:${plan.day}`, detail: how }).catch(() => undefined);
      } catch (error) {
        const tries = (plan.morningTries ?? 0) + 1;
        await store.savePlan(link.userId, { ...plan, morningTries: tries, sentMorning: tries >= MAX_TRIES });
        result.failed += 1;
        deps.warn?.(error instanceof WhatsAppSendError ? `digest_not_sent:${error.kind}${error.code ? `:${error.code}` : ""}` : "digest_not_sent");
      }
    } catch {
      // One user's trouble (a read that failed) never stops the others; the next tick tries again.
      result.failed += 1;
      deps.warn?.("nudge_user_failed");
    }
  }
  return result;
}
