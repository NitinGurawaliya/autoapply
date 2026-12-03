import { WhatsAppSendError, type WhatsAppClient } from "./client";
import { digestParams } from "./cards";
import type { View } from "./conversation";
import { copy, MORNING_TEMPLATE } from "./copy";
import { due, planFor } from "./schedule";
import type { LinkRow, Store } from "./store";
import type { WhatsAppStep } from "@/lib/funnel";

/**
 * Phase Y, Y3 (docs/whatsapp/TDD.md 4.6 items 1, 2, 4): the nudge, run every 5 minutes by the worker. For each user who has not
 * stopped: draw today's plan if it is missing, and when the morning is due send the digest: the template
 * `swipeapply_morning` ("Good morning. 12 jobs fit you today, 4 ready now." and a "Show me" button) when the 24-hour window is
 * closed, the same words as a free-form message with the button when it is open. A day with fewer than 2 jobs sends nothing.
 * Dependencies come in, so it is tested offline (scripts/whatsapp-test.ts). The template variables are two counts: no personal data.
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
  now?: () => Date;
  warn?: (what: string) => void;
};

export type NudgeResult = { planned: number; digests: number; skipped: number; failed: number };

const WINDOW_MS = 24 * 3600_000;
const MAX_TRIES = 3;

export async function runNudge(deps: NudgeDeps): Promise<NudgeResult> {
  const { store, client } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const result: NudgeResult = { planned: 0, digests: 0, skipped: 0, failed: 0 };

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

  for (const link of await store.listActiveLinks()) {
    try {
      const { plan, changed } = planFor(link, now);
      if (changed) {
        await store.savePlan(link.userId, plan);
        if (plan) result.planned += 1;
      }
      if (!plan || due(plan, now) !== "morning") continue;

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
