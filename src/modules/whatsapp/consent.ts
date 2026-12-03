import type { Incoming, Turn } from "./conversation";
import { copy } from "./copy";
import { isTimeZone, MAX_PAUSE_DAYS } from "./schedule";
import type { ConversationState } from "./state";
import type { ConsentPatch } from "./store";

/**
 * Phase Y, Y5 (docs/whatsapp/TDD.md 4.4 confirm_stop, 4.8): stop, start and pause, in plain words, by code and never by a
 * model. One small function, `consentStep`, that the conversation runs before anything else (an open question included) and
 * that Y6's fast path calls the same way:
 *
 *   "stop"            → confirm_stop: "Stop all messages from SwipeApply?" with Yes, stop / No, keep them.
 *   yes (in confirm)  → `optedOutAt = now`, "Stopped. Write *start* any time." → idle. Nothing proactive goes out after it.
 *   anything else     → "Kept." → the mode before (the deck or the question beside it kept as it was).
 *   a stopped user    → "start" opts back in with "Back on."; any other message opts back in too and goes on to the chat
 *                       (TDD 4.8: "until the user writes again"); "stop" again only repeats "Stopped."
 *   "pause N days"    → `pausedUntil = now + N days` (1 to 90; "a week" is 7), "Paused for N days. I'll message you again on 30 Nov."
 *   "start"/"resume"  → the pause cleared.
 *
 * Pure: it returns the replies, the state and the change to the link (`link`), which the caller writes. A message that is
 * none of these returns no turn (and, for a stopped user, only the opt-in).
 */

export type ConsentWord = { type: "stop" | "start" | "yes" | "no" } | { type: "pause"; days: number | null };
export type ConsentStep = { turn?: Turn; link?: ConsentPatch };

const fold = (text: string | undefined) => (text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const STOP = /^(stop|stop all|stop it|stop messages|stop all messages|stop sending|stop whatsapp|unsubscribe|opt out|optout)$/;
const START = /^(start|start again|restart|resume|unpause)$/;
const YES = /^(yes|y|yes stop|yes please|ok|okay|confirm|haan|ha)$/;
const NO = /^(no|n|no keep them|keep|keep them|dont stop|don t stop|nahi)$/;
const PAUSE = /^pause(?: for)?(?: (\d{1,3}|a|an|one) ?(day|days|d|week|weeks|w)?)?$/;

/** The consent word in a message, or null. Yes and no mean something only while a STOP waits for its answer. */
export function readConsentWord(message: Incoming): ConsentWord | null {
  if (message.kind === "button") {
    if (message.payload === copy.stopYes.id) return { type: "yes" };
    if (message.payload === copy.stopNo.id) return { type: "no" };
    return null;
  }
  if (message.kind !== "text") return null;
  const text = fold(message.text);
  if (STOP.test(text)) return { type: "stop" };
  if (START.test(text)) return { type: "start" };
  if (YES.test(text)) return { type: "yes" };
  if (NO.test(text)) return { type: "no" };
  const pause = PAUSE.exec(text);
  if (pause) {
    if (!pause[1]) return { type: "pause", days: null };
    const count = /^\d+$/.test(pause[1]) ? Number(pause[1]) : 1;
    const weeks = pause[2]?.startsWith("w") ?? false;
    return { type: "pause", days: Math.min(MAX_PAUSE_DAYS, Math.max(1, weeks ? count * 7 : count)) };
  }
  return null;
}

/** "30 Nov", in the user's zone. */
export const dayWords = (at: Date, timezone: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: isTimeZone(timezone) ? timezone : "Asia/Kolkata" }).format(at);

export function consentStep(input: {
  state: ConversationState | null;
  message: Incoming;
  optedOutAt: Date | null;
  pausedUntil: Date | null;
  morningAt: string;
  timezone: string;
  now: Date;
}): ConsentStep {
  const { state, now } = input;
  const stamp = now.toISOString();
  const word = readConsentWord(input.message);
  const idle: ConversationState = { mode: "idle", updatedAt: stamp };
  const keep = (): ConversationState => (state ? { ...state, updatedAt: stamp } : idle);
  const turn = (text: string, next: ConversationState, link?: ConsentPatch, buttons?: Array<{ id: string; title: string }>): ConsentStep => ({
    turn: { replies: [{ text, ...(buttons ? { buttons } : {}) }], state: next, funnel: [], ...(link ? { link } : {}) },
  });

  // Stopped: the user's own message opts them back in (start says so; anything else goes on to the chat as well).
  if (input.optedOutAt) {
    if (word?.type === "stop") return turn(copy.stopped(), idle);
    if (word?.type === "start") return turn(copy.started(input.morningAt), idle, { optedOutAt: null, pausedUntil: null });
    return { link: { optedOutAt: null } };
  }

  if (state?.mode === "confirm_stop") {
    if (word?.type === "yes" || word?.type === "stop") return turn(copy.stopped(), idle, { optedOutAt: now });
    // Anything else keeps the messages coming: the mode before, with its deck or question as it was.
    const { before, ...rest } = state;
    return turn(copy.kept(), { ...rest, mode: before ?? "idle", updatedAt: stamp });
  }

  if (word?.type === "stop") {
    const before = state?.mode ?? "idle";
    return turn(copy.confirmStop(), { ...(state ?? {}), mode: "confirm_stop", before, updatedAt: stamp }, undefined, [copy.stopYes, copy.stopNo]);
  }
  if (word?.type === "start") return turn(copy.started(input.morningAt), keep(), input.pausedUntil ? { pausedUntil: null } : undefined);
  if (word?.type === "pause") {
    if (word.days === null) return turn(copy.pauseHow(), keep());
    const until = new Date(now.getTime() + word.days * 24 * 3600_000);
    return turn(copy.paused(word.days, dayWords(until, input.timezone)), keep(), { pausedUntil: until });
  }
  return {};
}
