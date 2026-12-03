import { WhatsAppSendError, type WhatsAppClient } from "./client";
import { digestParams, dropParams, jobCard } from "./cards";
import { DECK_IDLE_MS, type View } from "./conversation";
import { copy, DROP_TEMPLATE, MORNING_TEMPLATE } from "./copy";
import { dayStart, dropCheck, due, planFor } from "./schedule";
import { readState, type DayPlan } from "./state";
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
 * Y5 (TDD 4.6 items 1 to 4, 4.8): the drops. A drop whose time has come goes out when `dropCheck` lets it (not in the quiet
 * hours, under the day's message cap, the gap since the last outbound, not in ask mode, not after the back-off) and a job of
 * today's set is still unswiped: the next one, as the plain card (its buttons carry the job id) while the 24-hour window is
 * open, as the template `swipeapply_drop` (company, role, the fit; quick replies Apply and Skip with the card's own button
 * ids) when it is closed. A drop that waits is tried at the next tick until its time has passed; one sent counts one more
 * `ignored` until the user writes.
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
  /** Y5: the `whatsapp_*` rules (modules/governance whatsappRules). Left out (Y3's tests), no drops are drawn or sent. */
  pace?: WhatsAppPace;
  /** The dice of the drop times; Math.random unless a test seeds it. */
  random?: () => number;
  now?: () => Date;
  warn?: (what: string) => void;
};

export type NudgeResult = { planned: number; digests: number; skipped: number; failed: number; drops: number; dropsGivenUp: number };

const WINDOW_MS = 24 * 3600_000;
const MAX_TRIES = 3;

export async function runNudge(deps: NudgeDeps): Promise<NudgeResult> {
  const { store, client } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const result: NudgeResult = { planned: 0, digests: 0, skipped: 0, failed: 0, drops: 0, dropsGivenUp: 0 };
  const pace = deps.pace;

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

  /** Y5: the due drop of this plan: sent, left for a later tick, or given up for today. */
  async function drop(link: LinkRow, plan: DayPlan, pace: WhatsAppPace) {
    const index = plan.nextDrop ?? 0;
    const giveUp = async () => {
      await store.savePlan(link.userId, { ...plan, nextDrop: index + 1 });
      result.dropsGivenUp += 1;
    };
    const outboundToday = await store.countOutboundSince(link.userId, dayStart(now, link.timezone));
    const verdict = dropCheck({ plan, link, now, pace, outboundToday });
    if (!verdict.send) {
      if (verdict.final) await giveUp();
      return;
    }
    // The next unswiped job of today's set; none left, no drop today at this time.
    const view = await deps.loadView(link.userId);
    const job = view?.jobs[0];
    if (!job) return giveUp();

    const target = { to: link.phone, userId: link.userId };
    let how: "free" | "template" | null = null;
    try {
      if (link.lastInboundAt && now.getTime() - link.lastInboundAt.getTime() < WINDOW_MS) {
        try {
          const card = jobCard(job);
          await client.sendButtons(target, card.text, card.buttons, card.footer);
          how = "free";
        } catch (error) {
          if (!(error instanceof WhatsAppSendError && error.kind === "window_closed")) throw error;
        }
      }
      if (!how) {
        const card = jobCard(job);
        // The template's quick replies carry the card's own Apply and Skip ids: a tap hours later is about this job.
        await client.sendTemplate(target, DROP_TEMPLATE, [...dropParams(job)], [card.buttons[0].id, card.buttons[1].id]);
        how = "template";
      }
    } catch (error) {
      // A drop is a nudge, not a promise: one that fails is given up for today, the next one is drawn as planned.
      await giveUp();
      result.failed += 1;
      deps.warn?.(error instanceof WhatsAppSendError ? `drop_not_sent:${error.kind}${error.code ? `:${error.code}` : ""}` : "drop_not_sent");
      return;
    }
    await store.savePlan(link.userId, { ...plan, nextDrop: index + 1, sentDrops: plan.sentDrops + 1 });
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
      const { plan, changed } = planFor(link, now, pace, deps.random);
      if (changed) {
        await store.savePlan(link.userId, plan);
        if (plan) result.planned += 1;
      }
      const what = due(plan, now);
      if (!plan || !what) continue;
      if (what === "drop") {
        if (pace) await drop(link, plan, pace);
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
