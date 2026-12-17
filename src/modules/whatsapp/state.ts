import { createHmac } from "node:crypto";
import { z } from "zod";

/**
 * Phase Y (docs/whatsapp/TDD.md 4.3, 4.4, 4.13): the switch, the phone number helpers and the Zod shapes of the two Json
 * columns on WhatsAppLink. A phone number is personal data: it is kept only in WhatsAppLink.phone, never logged, never in
 * an event, and shown masked.
 */

/** The whole feature is off unless WHATSAPP_ENABLED=1 (the same on the web app and every worker). */
export function whatsappEnabled() {
  return process.env.WHATSAPP_ENABLED === "1";
}

/** Y14: the chat onboards an unknown number (the welcome) and a signed-in user's "Hi" (G6) only with WHATSAPP_ONBOARDING=1. */
export function whatsappOnboardingEnabled() {
  return whatsappEnabled() && process.env.WHATSAPP_ONBOARDING === "1";
}

/** "+91 98765 43210", "91-98765-43210" or Meta's "919876543210" to E.164 "+919876543210"; null when it is not a plausible number. */
export function normalizePhone(input: string | null | undefined): string | null {
  const digits = (input ?? "").replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return null;
  return `+${digits}`;
}

/**
 * Wingman's own WhatsApp number. WhatsApp cannot message itself (Meta refuses it, code 100): nobody signs in with it and
 * nothing is sent to it (17 Dec: 55 job alerts to an account linked to it had failed).
 */
export function isOwnNumber(phone: string): boolean {
  const own = normalizePhone(process.env.WHATSAPP_NUMBER_E164);
  return own !== null && normalizePhone(phone) === own;
}

/** The numbers a test profile may link (WHATSAPP_TEST_NUMBERS, comma separated), normalised. */
export function testNumbers(): string[] {
  return (process.env.WHATSAPP_TEST_NUMBERS ?? "")
    .split(",")
    .map((entry) => normalizePhone(entry))
    .filter((entry): entry is string => entry !== null);
}

/** "+91 ••••• ••482" as the Account card draws it (design/whatsapp.html): the country code only for India, the last three digits. */
export function maskPhone(phone: string) {
  const digits = phone.replace(/\D/g, "");
  const tail = digits.slice(-3);
  const code = digits.startsWith("91") && digits.length === 12 ? "+91" : "+••";
  return `${code} ••••• ••${tail}`;
}

/**
 * A stable key for a number that is not the number: the queue group and the rate-limit keys use it, so no table other than
 * WhatsAppLink holds a phone. HMAC with the app secret, 16 hex characters.
 */
export function phoneKey(phone: string) {
  return createHmac("sha256", process.env.WHATSAPP_APP_SECRET ?? "wingman").update(phone).digest("hex").slice(0, 16);
}

/** Digits of WHATSAPP_NUMBER_E164, for the wa.me link; null when it is not set. */
export function businessNumberDigits() {
  const digits = (process.env.WHATSAPP_NUMBER_E164 ?? "").replace(/\D/g, "");
  return digits.length >= 8 ? digits : null;
}

/** The app's address for links in a chat message. */
export function appBase() {
  return (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
}

/** Y14 (TDD 4.4): the onboarding's steps in the order they are asked; `consent` (the link itself) comes before them. */
export const ONBOARD_STEPS = ["resume", "notice_period", "current_ctc", "expected_ctc", "email", "tracks", "preferred_location", "citizenship", "accept_acknowledgements"] as const;
export type OnboardStep = (typeof ONBOARD_STEPS)[number];

const isoString = z.string().refine((value) => !Number.isNaN(Date.parse(value)), "not a date");

/**
 * WhatsAppLink.state (§4.4). Y3 stores `idle` and `deck`, Y4 `ask`, Y5 `confirm_stop` (with `before`, the mode to go back
 * to when the user does not confirm; the deck or ask beside it is kept as it was). In `ask` a `deck` kept beside
 * it is the parked deck, resumed after the last answer. `ask.keys` are the question keys of the application in order,
 * `index` the one on screen, `answered` the keys answered in the chat so far (keys only: an answer's text is never kept
 * here), `misses` the replies that did not fit the question on screen (the second points to the app).
 */
export const conversationStateSchema = z.object({
  mode: z.enum(["idle", "deck", "ask", "confirm_stop", "onboard"]),
  before: z.enum(["idle", "deck", "ask", "onboard"]).optional(),
  deck: z.object({ jobIds: z.array(z.string()), at: z.number().int().min(0), shownAt: isoString }).optional(),
  ask: z
    .object({
      applicationId: z.string(),
      kind: z.enum(["answers", "code"]),
      index: z.number().int().min(0),
      keys: z.array(z.string()),
      answered: z.array(z.string()).optional(),
      misses: z.number().int().min(0).optional(),
    })
    .optional(),
  /**
   * Y6 (TDD 4.14 Memory): the last HISTORY_TURNS messages of the conversation with the agent (the user's and the agent's),
   * each cut to 500 characters with runs of 6 or more digits masked. Only messages the model saw are kept: an answer to a
   * form question or a code (ask mode) never reaches the model and is never written here. Cleared after 24 hours of
   * silence (`liveHistory`) and on unlink (the row goes).
   */
  history: z.array(z.object({ role: z.enum(["user", "agent"]), text: z.string().max(500), at: isoString })).optional(),
  /** Y6: the deck narrowed for this session only ("only remote ones"); dropped when the deck ends or times out. */
  filter: z.object({ remote: z.boolean().optional(), place: z.string().max(60).optional(), track: z.string().max(60).optional() }).optional(),
  /**
   * Y14 (docs/whatsapp-onboarding/TDD.md 4.4): the onboarding in progress, kept while the user is stopped (their next
   * message continues it) and dropped when it ends. `asking` is the step on screen (null while a step waits on the resume),
   * `sub` its follow-up (the days typed, a CTC typed, an email typed, the track list or one typed, another country, the
   * "what we found" change list),
   * `resume` the resume sent in this chat, `picked` the tracks chosen so far. Keys and choices only: no answer text.
   */
  onboard: z
    .object({
      asking: z.enum(ONBOARD_STEPS).nullable(),
      sub: z.enum(["days", "type", "pick", "other", "fix"]).optional(),
      resume: z.enum(["reading", "read", "failed"]).optional(),
      misses: z.number().int().min(0).optional(),
      emailConfirmed: z.boolean().optional(),
      picked: z.array(z.string().max(40)).max(14).optional(),
      startedAt: isoString,
      remindedAt: isoString.optional(),
    })
    .optional(),
  /** Y15: onboarding ended while the feed was still building; the start of that onboarding (the first card's seconds). */
  awaitingCards: isoString.optional(),
  updatedAt: isoString,
});
export type ConversationState = z.infer<typeof conversationStateSchema>;
export type OnboardState = NonNullable<ConversationState["onboard"]>;
export type HistoryEntry = NonNullable<ConversationState["history"]>[number];
export type DeckFilter = NonNullable<ConversationState["filter"]>;

/** Y6: how many messages the agent remembers, how long each may be, and the silence after which it forgets. */
export const HISTORY_TURNS = 6;
export const HISTORY_CHARS = 500;
export const HISTORY_TTL_MS = 24 * 3600_000;

/** Runs of 6 or more digits (a phone number, a code, an account number) masked before anything is remembered. */
export function maskDigits(text: string) {
  // ASCII and Devanagari digits (U+0966 to U+096F).
  return text.replace(/[0-9०-९]{6,}/g, (run) => "•".repeat(run.length));
}

/** The history still worth remembering: empty after 24 hours with nothing said. */
export function liveHistory(state: ConversationState | null, now: Date): HistoryEntry[] {
  const history = state?.history ?? [];
  const last = history[history.length - 1];
  if (!last || now.getTime() - Date.parse(last.at) > HISTORY_TTL_MS) return [];
  return history;
}

/** The history with these messages added: cut, masked, the last HISTORY_TURNS kept. */
export function remember(history: HistoryEntry[], entries: Array<{ role: HistoryEntry["role"]; text: string }>, now: Date): HistoryEntry[] {
  const at = now.toISOString();
  const added = entries
    .map((entry) => ({ role: entry.role, text: maskDigits(entry.text.replace(/\s+/g, " ").trim()).slice(0, HISTORY_CHARS), at }))
    .filter((entry) => entry.text.length > 0);
  return [...history, ...added].slice(-HISTORY_TURNS);
}

/**
 * WhatsAppLink.plan (§4.3): the day's morning, drawn once a day (Y3), and the drops sent today (Y9, TDD 4.15: a drop is a
 * new job, sent when it comes in). `sentJobs` and `scannedAt` carry over from one day's plan to the next. A plan stored
 * before Y9 (with `drops` and `nextDrop`) still reads: unknown keys are dropped.
 */
export const dayPlanSchema = z.object({
  day: z.string(),
  morning: isoString,
  sentMorning: z.boolean(),
  sentDrops: z.number().int().min(0),
  /** Y9: of `sentDrops`, the ones sent as the paid template (the window was closed). */
  sentTemplates: z.number().int().min(0).optional(),
  /** Y9: the jobs already dropped, newest last, the last SENT_JOBS_KEPT: a job is never dropped twice. */
  sentJobs: z.array(z.string()).optional(),
  /** Y9: the newest `Job.firstSeenAt` already looked at with nothing left to send: no new job since, no feed is read. */
  scannedAt: isoString.optional(),
  /** Y9: the last drop Meta refused; drops wait DROP_RETRY_MS after it (the job stays unsent). */
  dropFailedAt: isoString.optional(),
  /** Y3: failed attempts at the morning digest today; three and the day's digest is given up. */
  morningTries: z.number().int().min(0).optional(),
});
export const SENT_JOBS_KEPT = 200;
export type DayPlan = z.infer<typeof dayPlanSchema>;

/** A stored value read back: the parsed shape, or null when the column is empty or does not fit (the conversation then starts idle). */
export function readState(value: unknown): ConversationState | null {
  const parsed = conversationStateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function readPlan(value: unknown): DayPlan | null {
  const parsed = dayPlanSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
