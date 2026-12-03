import { explainOutcome } from "@/lib/explain";
import { askId, plain } from "./cards";
import { sendReply } from "./chat";
import { WhatsAppSendError, type WhatsAppClient } from "./client";
import { ASK_HOLD_MS, openAsk, type AskInfo } from "./conversation";
import { copy, NEEDS_YOU_TEMPLATE } from "./copy";
import { readState } from "./state";
import type { LinkRow, Store } from "./store";

/**
 * Phase Y, Y4 (docs/whatsapp/TDD.md 4.2 `whatsapp-send`, 4.7, 4.10): what the app tells a linked user unasked about an
 * application, one queue job each. Dependencies come in, so it is tested offline (scripts/whatsapp-test.ts); worker.ts binds
 * the real ones. Nothing here logs a number, a text or an answer.
 *
 *   question  the runner paused (answers or a code): inside the 24-hour window the first question (cards.question) and the
 *             chat enters ask; another application's ask on screen holds it back (TDD 4.4: oldest first, sent when that one
 *             ends); window closed, the template `swipeapply_needs_you` with "Answer here", and the question follows the tap.
 *             A Meta 131047 (window_closed) on the free-form sends the template once and is not retried further.
 *   result    the run ended: "Sent", "Didn't go through" with the reason in the app's words, or "Ready for you to press
 *             Submit". Inside the window only: a result is never a template (TDD 4.7 item 4: ten applications must not be
 *             ten paid messages at night); outside it the morning digest's free-form text counts it ("Yesterday: ...").
 */

export type OutboxMessage = { type: "question" | "result"; applicationId: string };

/** What a result message needs, read by the caller (worker.ts) from the application, its job and its events. */
export type ResultFacts = { status: string; error: string | null; company: string; title: string; withPerson: boolean; link: string };

export type OutboxDeps = {
  store: Store;
  client: Pick<WhatsAppClient, "sendText" | "sendButtons" | "sendList" | "sendTemplate">;
  /** The application's waiting questions; null when it no longer waits. */
  loadAsk(userId: string, applicationId: string): Promise<AskInfo | null>;
  /** The application's end; null when it is not the user's. */
  loadResult(userId: string, applicationId: string): Promise<ResultFacts | null>;
  now?: () => Date;
};

export type OutboxOutcome = "no_link" | "not_waiting" | "queued" | "asked" | "to_app" | "template" | "template_failed" | "nothing" | "waits" | "sent";

const WINDOW_MS = 24 * 3600_000;

export function windowOpen(link: Pick<LinkRow, "lastInboundAt">, now: Date) {
  return Boolean(link.lastInboundAt && now.getTime() - link.lastInboundAt.getTime() < WINDOW_MS);
}

/** The result line for an application's end, or null when the end is not one the chat reports (still running, a retry ahead). */
export function resultText(facts: ResultFacts): string | null {
  const role = plain(facts.title, 90);
  const company = plain(facts.company, 60);
  if (facts.status === "submitted") return copy.sent(role, company, facts.link);
  if (facts.status === "failed" || facts.status === "blocked" || facts.status === "cancelled") {
    const words = explainOutcome(facts.status, facts.error);
    return copy.notSent(role, company, copy.blocked(words.headline, words.next), facts.link);
  }
  // Handed to a person (Ashby's check, runner.ts PERSON_HANDOFF): the form is filled again in a window on their computer.
  if (facts.status === "queued" && facts.withPerson) return copy.handoff(facts.link);
  return null;
}

const isWindowClosed = (error: unknown) => error instanceof WhatsAppSendError && error.kind === "window_closed";

export async function deliver(userId: string, message: OutboxMessage, deps: OutboxDeps): Promise<OutboxOutcome> {
  const { store, client } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const link = await store.findLinkByUser(userId);
  if (!link || link.optedOutAt) return "no_link";
  const target = { to: link.phone, userId, applicationId: message.applicationId };

  if (message.type === "result") {
    const facts = await deps.loadResult(userId, message.applicationId);
    const text = facts ? resultText(facts) : null;
    if (!text) return "nothing";
    if (!windowOpen(link, now)) return "waits";
    try {
      await client.sendText(target, text);
      return "sent";
    } catch (error) {
      if (isWindowClosed(error)) return "waits";
      throw error;
    }
  }

  const info = await deps.loadAsk(userId, message.applicationId);
  if (!info) return "not_waiting";
  const state = readState(link.state);
  // Another application's question is on screen and still waits: this one follows when that ask ends (conversation.ts finish).
  const other = state?.mode === "ask" && state.ask && state.ask.applicationId !== message.applicationId ? state.ask.applicationId : null;
  if (other && now.getTime() - Date.parse(state!.updatedAt) < ASK_HOLD_MS && (await deps.loadAsk(userId, other))) return "queued";

  const template = () => client.sendTemplate(target, NEEDS_YOU_TEMPLATE, [plain(info.company, 60), plain(info.title, 90)], [askId.start(info.applicationId)]);
  if (windowOpen(link, now)) {
    const opened = openAsk(info, state, now);
    try {
      await sendReply(client, target, opened.reply);
      if (opened.state) await store.saveState(userId, opened.state);
      return opened.state ? "asked" : "to_app";
    } catch (error) {
      if (!isWindowClosed(error)) throw error;
      // Our clock said open, Meta's said closed: the template, once; no retry after it.
      try {
        await template();
        return "template";
      } catch {
        return "template_failed";
      }
    }
  }
  await template();
  return "template";
}
