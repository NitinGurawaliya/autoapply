import { ACKNOWLEDGEMENT_KEY, ACKNOWLEDGEMENT_QUESTION } from "@/modules/apply/acknowledgement";
import { CITIZENSHIP_KEY, CITIZENSHIP_QUESTION } from "@/modules/apply/abroad";
import { TRACKS, type Track } from "@/modules/jobs/functions";
import { WhatsAppSendError, type SendTarget, type WhatsAppClient } from "./client";
import { consentStep, readConsentWord } from "./consent";
import { jobCard } from "./cards";
import type { Reply, View } from "./conversation";
import { onboardCopy as say } from "./copy";
import { formatLpa, maskEmail, matchLocation, matchTrack, parseCountries, parseCtc, parseCtcPair, parseEmail, parseNoticeDays, TRACK_ROW } from "./onboard-parse";
import type { InternalEvent } from "./resume";
import { documentProblem, isMediaId } from "./resume";
import { inQuietHours } from "./schedule";
import { ONBOARD_STEPS, phoneKey, readState, testNumbers, type ConversationState, type OnboardState, type OnboardStep } from "./state";
import type { ConsentPatch, LinkRow, Store } from "./store";
import type { InboundMessage } from "./webhook";

/**
 * Y14 (docs/whatsapp-onboarding/TDD.md 4.4, 4.5 S1): the onboarding conversation. A number nobody linked gets the welcome
 * (W1) and, on Get started, an account; then fixed steps with buttons, each skipped when its answer already exists (the
 * facts are read fresh each message, from the same tables the web writes). The agent is never called here. Pure given its
 * dependencies, so scripts/whatsapp-onboard-test.ts runs it offline; worker.ts binds the real ones. Nothing here logs a
 * number, an email, a CTC or any text the user wrote: only kinds.
 */

/** What the steps need to know, read once per message (one query in the real binding). */
export type OnboardFacts = {
  hasResume: boolean;
  /** Profile.email when it is a real address, else "". */
  email: string;
  tracks: string[];
  /** tracksOf(profile): what the resume suggests, for Q5. */
  suggestedTracks: string[];
  /** Profile.country, the home country Q7 offers; null means India. */
  country: string | null;
  firstName: string | null;
  /** The user's own answers (source = user), by key. */
  answers: Record<string, string>;
  /** Y18: what the resume gave, for the "what we found" message: the current title, the years, the skills in order. */
  role?: string | null;
  years?: number | null;
  skills?: string[];
  /** Y18: open jobs that fit the suggested tracks, set just before the message goes (null when not known in time). */
  fitCount?: number | null;
};

export type OnboardRules = { signupsPerDay: number; reminders: number; quietHours: [string, string] };
export type OnboardFunnel = "whatsapp_onboard_start" | "whatsapp_onboard_done" | "whatsapp_onboard_first_card";

export type OnboardDeps = {
  store: Pick<Store, "saveState" | "updateConsent">;
  client: Pick<WhatsAppClient, "sendText" | "sendButtons" | "sendList">;
  facts: (userId: string) => Promise<OnboardFacts>;
  saveAnswer: (userId: string, key: string, question: string, answer: string) => Promise<void>;
  saveEmail: (userId: string, email: string) => Promise<void>;
  saveTracks: (userId: string, tracks: string[]) => Promise<void>;
  /** Queues `whatsapp-resume` with emailLater (the email is asked in the chat). */
  readResume: (userId: string, mediaId: string, phone: string) => Promise<void>;
  /** createPhoneUser with source chat: the User and its link (consentAt now) in one transaction. */
  createUser: (phone: string, name: string | null) => Promise<{ ok: true; userId: string } | { ok: false; reason: string }>;
  /** The test reset (TDD 4.8): deletes a phone-made user only; false for any other. */
  resetTestUser: (userId: string) => Promise<boolean>;
  allow: (key: string, max: number, windowSeconds: number) => Promise<boolean>;
  rules: OnboardRules;
  /**
   * Y15 (TDD 4.5 S1 steps 7-8): the first cards. `ready`: today's set exists (`hasSetToday`, nothing built); `view`: its
   * open jobs as the chat's cards; `warm`: queue `whatsapp-warm` (the user's feed, then `feed_ready`). Left out (Y14), the
   * end is W8c alone.
   */
  cards?: { ready: (userId: string) => Promise<boolean>; view: (userId: string) => Promise<View | null>; warm: (userId: string, phone: string) => Promise<void> };
  track: (step: OnboardFunnel, userId: string, detail: string) => Promise<void>;
  /** Y18: open jobs in the user's country with these tracks; left out, the message has no count. Waited for 2 s at most. */
  fitCount?: (userId: string, tracks: string[]) => Promise<number | null>;
  now?: () => Date;
  warn?: (what: string) => void;
};

const DAY = 24 * 3600;
const HOUR_MS = 3600_000;
/** After this long without a word, a reply that doesn't fit is a return, not a miss: the first missing step is asked. */
const RETURN_GAP_MS = 12 * HOUR_MS;
const REMIND_AFTER_MS = 2 * HOUR_MS;
/** The reminder is free-form, so it goes only while the 24-hour window is open, with a margin. */
const WINDOW_MS = 24 * HOUR_MS - 10 * 60_000;
/** Steps that need the resume read: asked only once it is. */
const NEEDS_RESUME = new Set<OnboardStep>(["email", "tracks"]);
const LOCATION_OF: Record<string, string> = { "ob:loc:india": "India", "ob:loc:india_us": "India,US", "ob:loc:anywhere": "India,US,Other" };
const QUESTION: Partial<Record<OnboardStep, string>> = {
  notice_period: "Notice period",
  current_ctc: "Current CTC",
  expected_ctc: "Expected CTC",
  preferred_location: "Preferred location",
  citizenship: CITIZENSHIP_QUESTION,
  accept_acknowledgements: ACKNOWLEDGEMENT_QUESTION,
};
const KEY: Partial<Record<OnboardStep, string>> = { citizenship: CITIZENSHIP_KEY, accept_acknowledgements: ACKNOWLEDGEMENT_KEY };

const fold = (text: string | undefined) => (text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const isGreeting = (message: InboundMessage) => message.kind === "text" && /^(hi+|hello|hey|hai|helo|hola|namaste|good (morning|afternoon|evening))$/.test(fold(message.text));
const isHelp = (message: InboundMessage) => message.kind === "text" && /^(help|what is this|what s this|\?)$/.test(fold(message.text) || (message.text ?? "").trim());
const isReset = (message: InboundMessage) => message.kind === "text" && fold(message.text) === "reset";
const tapped = (message: InboundMessage) => (message.kind === "button" || message.kind === "list" ? (message.payload ?? "") : "");
const said = (message: InboundMessage) => (message.kind === "text" ? (message.text ?? "").trim() : "");

export const emptyOnboard = (now: Date): OnboardState => ({ asking: null, startedAt: now.toISOString() });

/** True while the user is onboarding: in the mode, stopped part way (the state kept), or asked to confirm a stop in it. */
export function inOnboarding(state: ConversationState | null) {
  return Boolean(state && (state.mode === "onboard" || state.onboard || (state.mode === "confirm_stop" && state.before === "onboard")));
}

/** A linked user whose message goes to onboarding: onboarding already, or no resume yet with no other conversation open (G6). */
export async function wantsOnboarding(link: LinkRow, deps: Pick<OnboardDeps, "facts">): Promise<boolean> {
  const state = readState(link.state);
  if (inOnboarding(state)) return true;
  if (state && state.mode !== "idle") return false;
  return !(await deps.facts(link.userId)).hasResume;
}

function stepDone(step: OnboardStep, facts: OnboardFacts, onboard: OnboardState): boolean {
  switch (step) {
    case "resume":
      return facts.hasResume || onboard.resume === "reading" || onboard.resume === "read";
    case "email":
      // A resume read in this chat brings its email unconfirmed: asked once. A web user's email was confirmed there.
      return Boolean(facts.email) && (onboard.resume === undefined || onboard.emailConfirmed === true);
    case "tracks":
      return facts.tracks.length > 0;
    default:
      return Boolean(facts.answers[KEY[step] ?? step]?.trim());
  }
}

/** The first step not done (TDD 4.4), or null when every one is. */
export function nextStep(facts: OnboardFacts, onboard: OnboardState): OnboardStep | null {
  return ONBOARD_STEPS.find((step) => !stepDone(step, facts, onboard)) ?? null;
}

const trackName = (id: string) => (TRACKS as readonly string[]).includes(id) ? TRACK_ROW[id as Track] : id;
const suggested = (facts: OnboardFacts) => facts.suggestedTracks.filter((id) => (TRACKS as readonly string[]).includes(id));

/**
 * Y18 (TDD 4.14.3): the email step becomes "what we found" when the resume was read in this chat, it has an email not yet
 * confirmed, and no tracks are saved: one message for the email and the tracks.
 */
const showsFound = (facts: OnboardFacts, onboard: OnboardState) => onboard.resume === "read" && Boolean(facts.email) && onboard.emailConfirmed !== true && facts.tracks.length === 0;
const FIT_WAIT_MS = 2000;
const home = (facts: OnboardFacts) => facts.country?.trim() || "India";

/**
 * The 6 Dec cut: "what we found" also shows where to work (India, for a home in India) and the citizenship (the home
 * country), each only while unanswered; Looks right saves them with the email and the tracks. The user sees and confirms
 * them, so they are the user's answers (source user), not guesses.
 */
function foundGuesses(facts: OnboardFacts): Array<[OnboardStep, string]> {
  const out: Array<[OnboardStep, string]> = [];
  if (!facts.answers.preferred_location?.trim() && home(facts).toLowerCase() === "india") out.push(["preferred_location", "India"]);
  if (!facts.answers[CITIZENSHIP_KEY]?.trim()) out.push(["citizenship", home(facts)]);
  return out;
}
const guessOf = (facts: OnboardFacts, step: OnboardStep) => foundGuesses(facts).find(([key]) => key === step)?.[1] ?? null;

/** The track list: the suggested ones first, then the rest, 9 at most, and "Other (type it)" as the 10th row. */
function trackList(facts: OnboardFacts, picked: string[]): Reply {
  const order = [...facts.suggestedTracks, ...TRACKS].filter((id, at, all) => all.indexOf(id) === at && !picked.includes(id) && (TRACKS as readonly string[]).includes(id));
  const rows = order.slice(0, 9).map((id) => ({ id: `ob:track:${id}`, title: trackName(id) }));
  return { text: say.tracksPick, list: { label: say.tracksLabel, rows: [...rows, say.trackOther] } };
}

/** The question for a step (§5). */
export function ask(step: OnboardStep, facts: OnboardFacts, onboard: OnboardState): Reply {
  switch (step) {
    case "resume":
      return { text: say.resume };
    case "notice_period":
      return { text: onboard.resume === "reading" ? say.notice : say.noticeAfter, list: { label: say.noticeLabel, rows: say.noticeRows } };
    case "current_ctc":
      return { text: say.currentCtc, buttons: [say.fresher] };
    case "expected_ctc": {
      const current = parseCtc(facts.answers.current_ctc);
      if (!current || current <= 0) return { text: say.expectedTyped };
      return { text: say.expectedCtc, buttons: [say.raise(20, formatLpa(current * 1.2)), say.raise(30, formatLpa(current * 1.3)), say.typeIt] };
    }
    case "email":
      if (showsFound(facts, onboard)) {
        const text = say.found({ name: facts.firstName, role: facts.role?.trim() || null, years: facts.years ?? null, skills: (facts.skills ?? []).slice(0, 3), email: maskEmail(facts.email), roles: suggested(facts).map(trackName), location: guessOf(facts, "preferred_location"), citizenship: guessOf(facts, "citizenship"), count: facts.fitCount ?? null });
        return { text, buttons: [say.foundOk, say.foundChange] };
      }
      return facts.email ? { text: say.emailConfirm(maskEmail(facts.email)), buttons: [say.emailYes, say.emailOther] } : { text: say.emailType };
    case "tracks": {
      const names = facts.suggestedTracks.filter((id) => (TRACKS as readonly string[]).includes(id)).map(trackName);
      return names.length ? { text: say.tracks(names), buttons: [say.tracksOk, say.tracksChange] } : trackList(facts, onboard.picked ?? []);
    }
    case "preferred_location":
      return { text: say.location, buttons: say.locations };
    case "citizenship":
      return { text: say.citizenship, buttons: [say.citizenshipHome(facts.country?.trim() || "India"), say.citizenshipOther] };
    case "accept_acknowledgements":
      return { text: say.acknowledgements, buttons: [say.ackYes, say.ackNo] };
  }
}

/** What a step's miss says, in place of the question's own words (its buttons or list kept). */
const MISS: Record<OnboardStep, string> = {
  resume: say.resumeMiss,
  notice_period: say.noticeMiss,
  current_ctc: say.currentMiss,
  expected_ctc: say.expectedMiss,
  email: say.emailMiss,
  tracks: say.tracksMiss,
  preferred_location: say.locationMiss,
  citizenship: say.citizenshipMiss,
  accept_acknowledgements: say.ackMiss,
};

type Outcome =
  | { kind: "save"; key?: OnboardStep; value?: string; email?: string; confirmEmail?: true; tracks?: string[]; prefix?: string; pickRoles?: true; answers?: Array<[OnboardStep, string]>; typeEmail?: true }
  | { kind: "sub"; sub?: OnboardState["sub"]; picked?: string[]; reply: Reply }
  | { kind: "resume"; mediaId: string }
  | { kind: "problem"; reply: Reply }
  | { kind: "miss"; text?: string };

const addedReply = (id: string): Reply => ({ text: say.trackAdded(trackName(id)), buttons: [say.tracksDone, say.tracksMore, say.tracksReset] });

/** One message read against the step on screen. */
function answer(step: OnboardStep, message: InboundMessage, facts: OnboardFacts, onboard: OnboardState): Outcome {
  const tap = tapped(message);
  const text = said(message);
  const sub = onboard.sub;
  switch (step) {
    case "resume": {
      if (message.kind !== "document") return { kind: "miss" };
      const problem = documentProblem(message);
      if (problem === "not_pdf") return { kind: "problem", reply: { text: say.notPdf } };
      if (problem === "too_big") return { kind: "problem", reply: { text: say.tooBig } };
      if (!message.mediaId || !isMediaId(message.mediaId)) return { kind: "problem", reply: { text: say.notReceived } };
      return { kind: "resume", mediaId: message.mediaId };
    }
    case "notice_period": {
      if (tap === "ob:notice:more") return { kind: "sub", sub: "days", reply: { text: say.noticeDays } };
      const fromTap = /^ob:notice:(\d{1,3})$/.exec(tap);
      const days = fromTap ? Number(fromTap[1]) : text ? parseNoticeDays(text) : null;
      return days === null ? { kind: "miss" } : { kind: "save", key: step, value: String(days) };
    }
    case "current_ctc": {
      if (tap === say.fresher.id || /^(fresher|i m a fresher|not working|unemployed|student|none|nil|na|0)$/.test(fold(text))) return { kind: "save", key: step, value: "0", prefix: say.saved };
      // 6 Dec: both CTCs in one message; one number is the current CTC and the expected step follows, as before.
      const pair = parseCtcPair(text);
      if (!pair) return { kind: "miss" };
      const [current, expected] = pair;
      if (expected !== null && expected > 0) return { kind: "save", answers: [["current_ctc", formatLpa(current)], ["expected_ctc", formatLpa(expected)]], prefix: say.saved };
      return { kind: "save", key: step, value: formatLpa(current), prefix: say.saved };
    }
    case "expected_ctc": {
      if (tap === say.typeIt.id) return { kind: "sub", sub: "type", reply: { text: say.expectedType } };
      const raise = /^ob:exp:(20|30)$/.exec(tap);
      const current = parseCtc(facts.answers.current_ctc);
      if (raise && current) return { kind: "save", key: step, value: formatLpa(current * (1 + Number(raise[1]) / 100)) };
      const lakhs = parseCtc(text);
      return lakhs === null || lakhs <= 0 ? { kind: "miss" } : { kind: "save", key: step, value: formatLpa(lakhs) };
    }
    case "email": {
      if ((!sub || sub === "fix") && showsFound(facts, onboard)) {
        const roles = suggested(facts);
        const guesses = foundGuesses(facts);
        const without = (step: OnboardStep) => guesses.filter(([key]) => key !== step);
        const tracksOrPick = roles.length ? { tracks: roles } : { pickRoles: true as const };
        const yes = tap === say.foundOk.id || (!sub && /^(yes|y|yeah|yep|correct|right|looks right|all right|ok|okay|haan|ha)$/.test(fold(text)));
        if (yes) return { kind: "save", confirmEmail: true, answers: guesses, ...tracksOrPick };
        if (tap === say.foundChange.id) return { kind: "sub", sub: "fix", reply: { text: say.fixPick, list: { label: say.fixLabel, rows: say.fixRows } } };
        // Change one thing: the rest is saved as shown, and that one is asked as its own step.
        if (tap === "ob:fix:roles") return { kind: "save", confirmEmail: true, answers: guesses, pickRoles: true };
        if (tap === "ob:fix:email") return { kind: "save", answers: guesses, ...(roles.length ? { tracks: roles } : {}), typeEmail: true };
        if (tap === "ob:fix:location") return { kind: "save", confirmEmail: true, answers: without("preferred_location"), ...tracksOrPick };
        if (tap === "ob:fix:citizenship") return { kind: "save", confirmEmail: true, answers: without("citizenship"), ...tracksOrPick };
      }
      if (tap === say.emailYes.id && facts.email) return { kind: "save", confirmEmail: true };
      if (tap === say.emailOther.id) return { kind: "sub", sub: "type", reply: { text: say.emailType } };
      if (!sub && facts.email && /^(yes|y|yeah|yep|correct|right|ok|okay|haan|ha)$/.test(fold(text))) return { kind: "save", confirmEmail: true };
      const email = parseEmail(text);
      return email ? { kind: "save", email } : { kind: "miss" };
    }
    case "tracks": {
      const picked = onboard.picked ?? [];
      if (tap === say.tracksOk.id || (!sub && /^(yes|y|looks right|right|correct|ok|okay)$/.test(fold(text)))) {
        const suggested = facts.suggestedTracks.filter((id) => (TRACKS as readonly string[]).includes(id));
        return suggested.length ? { kind: "save", tracks: suggested } : { kind: "sub", sub: "pick", reply: trackList(facts, picked) };
      }
      if (tap === say.tracksChange.id || tap === say.tracksMore.id) return { kind: "sub", sub: "pick", reply: trackList(facts, picked) };
      if (tap === say.tracksReset.id) return { kind: "sub", sub: "pick", picked: [], reply: trackList(facts, []) };
      if (tap === say.tracksDone.id) return picked.length ? { kind: "save", tracks: picked } : { kind: "sub", sub: "pick", reply: trackList(facts, picked) };
      if (tap === say.trackOther.id) return { kind: "sub", sub: "other", reply: { text: say.trackType } };
      const fromTap = /^ob:track:([a-z_]+)$/.exec(tap)?.[1];
      const chosen = fromTap && (TRACKS as readonly string[]).includes(fromTap) ? fromTap : text ? matchTrack(text) : null;
      if (!chosen) return { kind: "miss", text: sub ? say.trackMiss : undefined };
      const next = picked.includes(chosen) ? picked : [...picked, chosen].slice(0, 14);
      return { kind: "sub", sub: "pick", picked: next, reply: addedReply(chosen) };
    }
    case "preferred_location": {
      const value = LOCATION_OF[tap] ?? (text ? matchLocation(text) : null);
      return value ? { kind: "save", key: step, value } : { kind: "miss" };
    }
    case "citizenship": {
      const home = facts.country?.trim() || "India";
      if (tap === "ob:cit:home") return { kind: "save", key: step, value: home };
      if (tap === say.citizenshipOther.id) return { kind: "sub", sub: "other", reply: { text: say.citizenshipType } };
      const countries = parseCountries(text);
      return countries ? { kind: "save", key: step, value: countries } : { kind: "miss" };
    }
    case "accept_acknowledgements": {
      if (tap === say.ackYes.id || /^(yes|y|yes accept them|accept|ok|okay|sure|haan)$/.test(fold(text))) return { kind: "save", key: step, value: "Yes" };
      if (tap === say.ackNo.id || /^(no|n|no ask each time|ask each time|ask me|nahi)$/.test(fold(text))) return { kind: "save", key: step, value: "No" };
      return { kind: "miss" };
    }
  }
}

type Session = { replies: Reply[]; onboard: OnboardState; facts: OnboardFacts; done: boolean; endState?: ConversationState; firstCard?: boolean };

/** Moves to the first missing step: its question, "still reading" when it needs the resume, or the end. */
function advance(session: Session) {
  const step = nextStep(session.facts, session.onboard);
  session.onboard = { ...session.onboard, sub: undefined, misses: 0 };
  if (!step) {
    // The end's messages depend on the feed (`end` below); without the cards (Y14) it is W8c.
    session.done = true;
    return;
  }
  if (NEEDS_RESUME.has(step) && session.onboard.resume === "reading") {
    session.onboard.asking = null;
    session.replies.push({ text: say.stillReading });
    return;
  }
  session.onboard.asking = step;
  session.replies.push(ask(step, session.facts, session.onboard));
}

/** Y18: the fit count put into a "what we found" message about to go, when known within 2 s; else it goes without. */
async function fillFit(session: Session, deps: OnboardDeps, userId: string) {
  const at = session.replies.findIndex((reply) => reply.buttons?.some((button) => button.id === say.foundOk.id));
  const tracks = suggested(session.facts);
  if (at < 0 || !deps.fitCount || tracks.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), FIT_WAIT_MS)));
  const count = await Promise.race([deps.fitCount(userId, tracks).catch(() => null), late]).finally(() => clearTimeout(timer));
  if (!count) return;
  session.facts.fitCount = count;
  session.replies[at] = ask("email", session.facts, session.onboard);
}

async function send(deps: Pick<OnboardDeps, "client" | "warn">, target: SendTarget, replies: Reply[]) {
  for (const reply of replies) {
    try {
      if (reply.buttons) await deps.client.sendButtons(target, reply.text, reply.buttons, reply.footer);
      else if (reply.list) await deps.client.sendList(target, reply.text, reply.list.label, reply.list.rows, reply.footer);
      else await deps.client.sendText(target, reply.text);
    } catch (error) {
      deps.warn?.(error instanceof WhatsAppSendError ? `onboard_reply_not_sent:${error.kind}` : "onboard_reply_not_sent");
    }
  }
}

function finish(session: Session, now: Date): ConversationState {
  const stamp = now.toISOString();
  if (session.done) return session.endState ?? { mode: "idle", updatedAt: stamp };
  return { mode: "onboard", onboard: session.onboard, updatedAt: stamp };
}

const secondsSince = (iso: string, now: Date) => Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 1000));

/** The lead line, the first card (Apply, Skip, More) and the one-time line; the deck of today's open jobs. */
function firstCard(session: Session, view: View, lead: string, now: Date) {
  const ids = view.jobs.map((job) => job.id);
  const card = jobCard(view.jobs[0], { at: 0, of: ids.length });
  session.replies.push({ text: lead }, { text: card.text, buttons: card.buttons, footer: card.footer }, { text: say.afterFirstCard });
  session.endState = { mode: "deck", deck: { jobIds: ids, at: 0, shownAt: now.toISOString() }, updatedAt: now.toISOString() };
  session.firstCard = true;
}

/** The end (TDD 4.4 "Done"): the first card when today's set is built, else W8c and the card on feed_ready; W8d when none fits. */
async function end(session: Session, deps: OnboardDeps, userId: string, phone: string, now: Date) {
  if (!session.done || session.endState) return;
  const name = session.facts.firstName;
  const stamp = now.toISOString();
  session.endState = { mode: "idle", updatedAt: stamp };
  if (!deps.cards) {
    session.replies.push({ text: say.finding(name) });
    return;
  }
  try {
    if (await deps.cards.ready(userId)) {
      const view = await deps.cards.view(userId);
      if (view && view.jobs.length > 0) firstCard(session, view, say.allSet(name), now);
      else session.replies.push({ text: say.nothingYet(name) });
      return;
    }
    await deps.cards.warm(userId, phone);
  } catch {
    deps.warn?.("onboard_cards_failed");
  }
  session.replies.push({ text: say.finding(name) });
  session.endState = { mode: "idle", awaitingCards: session.onboard.startedAt, updatedAt: stamp };
}

async function recordDone(deps: OnboardDeps, userId: string, session: Session, now: Date) {
  const seconds = `seconds:${secondsSince(session.onboard.startedAt, now)}`;
  await deps.track("whatsapp_onboard_done", userId, seconds).catch(() => undefined);
  if (session.firstCard) await deps.track("whatsapp_onboard_first_card", userId, seconds).catch(() => undefined);
}

/**
 * A number nobody linked (TDD 4.5 S1 steps 2–3): "hi" gets the welcome (3 a day to one number, and no row is made), How it
 * works its three lines, Get started the account (the day's signups allowing) and the first step.
 */
export async function startOrContinue(message: InboundMessage, deps: OnboardDeps): Promise<string> {
  const now = (deps.now ?? (() => new Date()))();
  const key = phoneKey(message.from);
  const target = { to: message.from, userId: null };
  const tap = tapped(message);
  if (tap === say.getStarted.id) {
    if (!(await deps.allow("wa-signups", deps.rules.signupsPerDay, DAY))) {
      await send(deps, target, [{ text: say.signupsFull }]);
      return "onboard_signups_full";
    }
    const made = await deps.createUser(message.from, message.name ?? null);
    if (!made.ok) {
      deps.warn?.(`onboard_not_created:${made.reason}`);
      return "onboard_not_created";
    }
    const onboard: OnboardState = { asking: "resume", startedAt: now.toISOString() };
    await send(deps, { to: message.from, userId: made.userId }, [{ text: say.resume }]);
    await deps.store.saveState(made.userId, { mode: "onboard", onboard, updatedAt: now.toISOString() });
    await deps.track("whatsapp_onboard_start", made.userId, "chat").catch(() => undefined);
    return "onboard_started";
  }
  if (tap === say.howItWorksButton.id) {
    if (!(await deps.allow(`wa-how:${key}`, 3, DAY))) return "onboard_silent";
    await send(deps, target, [{ text: say.howItWorks, buttons: [say.getStarted] }]);
    return "onboard_how";
  }
  if (!(await deps.allow(`wa-welcome:${key}`, 3, DAY))) return "onboard_silent";
  await send(deps, target, [{ text: say.welcome(), buttons: [say.getStarted, say.howItWorksButton] }]);
  return "onboard_welcomed";
}

/**
 * The test reset (TDD 4.8): "reset" from a test number deletes its phone-made user, so the run can start again from "hi".
 * Y17: checked for every linked message (chat.ts), not only while onboarding, since a finished run is in the chat.
 */
export async function testReset(link: LinkRow, message: InboundMessage, deps: Pick<OnboardDeps, "resetTestUser" | "client" | "warn">): Promise<boolean> {
  if (!isReset(message) || !testNumbers().includes(link.phone) || !(await deps.resetTestUser(link.userId))) return false;
  await send(deps, { to: message.from, userId: null }, [{ text: say.testReset }]);
  return true;
}

/** One message from a linked user who is onboarding (TDD 4.4 "Transitions inside mode: onboard"). */
export async function onboardMessage(link: LinkRow, message: InboundMessage, deps: OnboardDeps): Promise<string> {
  const now = (deps.now ?? (() => new Date()))();
  const target = { to: message.from, userId: link.userId };
  const state = readState(link.state);
  const onboard: OnboardState = state?.onboard ?? emptyOnboard(now);

  if (await testReset(link, message, deps)) return "onboard_reset";

  // Consent words first, as for any linked user. A stop keeps the link and the answers; the next message continues.
  const word = readConsentWord(message);
  let patch: ConsentPatch | undefined;
  const replies: Reply[] = [];
  if (link.optedOutAt || state?.mode === "confirm_stop" || word?.type === "stop") {
    const asState: ConversationState = { ...(state ?? { updatedAt: now.toISOString() }), mode: state?.mode === "confirm_stop" ? "confirm_stop" : "onboard", onboard, updatedAt: now.toISOString() };
    const step = consentStep({ state: asState, message, optedOutAt: link.optedOutAt, pausedUntil: link.pausedUntil, morningAt: link.morningAt, timezone: link.timezone, now });
    if (step.turn) {
      const consent = step.turn.link ?? step.link;
      if (consent) await deps.store.updateConsent(link.userId, consent);
      const next = step.turn.state;
      if (next.mode === "confirm_stop") {
        await send(deps, target, step.turn.replies);
        await deps.store.saveState(link.userId, next);
        return "onboard_confirm_stop";
      }
      if (consent?.optedOutAt || next.mode === "idle") {
        await send(deps, target, step.turn.replies);
        await deps.store.saveState(link.userId, { mode: "idle", onboard: { ...onboard, sub: undefined }, updatedAt: now.toISOString() });
        return "onboard_stopped";
      }
      // Not stopped after all: the question again after the line that says so.
      replies.push(...step.turn.replies);
      const facts = await deps.facts(link.userId);
      const session: Session = { replies, onboard, facts, done: false };
      if (onboard.asking) replies.push(ask(onboard.asking, facts, onboard));
      else advance(session);
      await end(session, deps, link.userId, message.from, now);
      await send(deps, target, session.replies);
      await deps.store.saveState(link.userId, finish(session, now));
      if (session.done) await recordDone(deps, link.userId, session, now);
      return "onboard_kept";
    }
    if (step.link) {
      patch = step.link;
      await deps.store.updateConsent(link.userId, step.link);
    }
  }

  const facts = await deps.facts(link.userId);
  const session: Session = { replies, onboard, facts, done: false };

  if (isHelp(message)) {
    replies.push({ text: say.help });
    if (onboard.asking) replies.push(ask(onboard.asking, facts, onboard));
    else advance(session);
    await end(session, deps, link.userId, message.from, now);
    await send(deps, target, session.replies);
    await deps.store.saveState(link.userId, finish(session, now));
    if (session.done) await recordDone(deps, link.userId, session, now);
    return "onboard_help";
  }

  const asking = onboard.asking;
  const outcome: Outcome = asking ? answer(asking, message, facts, onboard) : { kind: "miss" };
  const away = state ? now.getTime() - Date.parse(state.updatedAt) > RETURN_GAP_MS : true;
  let result = "onboard_answered";
  switch (outcome.kind) {
    case "miss": {
      if (!asking || isGreeting(message) || away || patch) {
        // A return (hi, a long gap, a stopped user's first word): the first missing step, no miss counted.
        advance(session);
        result = "onboard_resumed";
        break;
      }
      const misses = (onboard.misses ?? 0) + 1;
      session.onboard = { ...onboard, misses };
      const question = ask(asking, facts, onboard);
      if (misses === 1) replies.push({ ...question, text: outcome.text ?? MISS[asking] });
      else replies.push({ text: say.help }, outcome.text ? { ...question, text: outcome.text } : question);
      result = "onboard_miss";
      break;
    }
    case "problem":
      replies.push(outcome.reply);
      result = "onboard_resume_refused";
      break;
    case "sub":
      session.onboard = { ...onboard, sub: outcome.sub, misses: 0, ...(outcome.picked ? { picked: outcome.picked } : {}) };
      replies.push(outcome.reply);
      break;
    case "resume":
      try {
        await deps.readResume(link.userId, outcome.mediaId, message.from);
      } catch {
        deps.warn?.("onboard_resume_not_queued");
        replies.push({ text: say.notReceived });
        result = "onboard_resume_not_queued";
        break;
      }
      session.onboard = { ...onboard, resume: "reading" };
      replies.push({ text: say.received });
      advance(session);
      result = "onboard_resume_reading";
      break;
    case "save": {
      const answers: Array<[OnboardStep, string]> = [...(outcome.answers ?? []), ...(outcome.key && outcome.value !== undefined ? [[outcome.key, outcome.value] as [OnboardStep, string]] : [])];
      for (const [step, value] of answers) {
        const key = KEY[step] ?? step;
        await deps.saveAnswer(link.userId, key, QUESTION[step] ?? step, value);
        facts.answers = { ...facts.answers, [key]: value };
      }
      if (outcome.email) {
        await deps.saveEmail(link.userId, outcome.email);
        facts.email = outcome.email;
      }
      if (outcome.email || outcome.confirmEmail) session.onboard = { ...session.onboard, emailConfirmed: true };
      if (outcome.tracks) {
        await deps.saveTracks(link.userId, outcome.tracks);
        facts.tracks = outcome.tracks;
        session.onboard = { ...session.onboard, picked: undefined };
        // Y15: the feed builds while the last three steps are answered.
        await deps.cards?.warm(link.userId, message.from).catch(() => deps.warn?.("onboard_warm_not_queued"));
      }
      advance(session);
      // Y18: Change roles (or Looks right with no tracks found) opens the list itself, not the "is that right" question.
      if (outcome.pickRoles && session.onboard.asking === "tracks") {
        session.onboard = { ...session.onboard, sub: "pick", picked: [] };
        session.replies[session.replies.length - 1] = trackList(facts, []);
      }
      // The change list's Email: the address typed, not the "is that right" question.
      if (outcome.typeEmail && session.onboard.asking === "email") {
        session.onboard = { ...session.onboard, sub: "type" };
        session.replies[session.replies.length - 1] = { text: say.emailType };
      }
      const first = session.replies[0];
      if (outcome.prefix && first && !session.done) session.replies[0] = { ...first, text: `${outcome.prefix} ${first.text}` };
      break;
    }
  }
  await fillFit(session, deps, link.userId);
  await end(session, deps, link.userId, message.from, now);
  await send(deps, target, session.replies);
  await deps.store.saveState(link.userId, finish(session, now));
  if (session.done) {
    await recordDone(deps, link.userId, session, now);
    return "onboard_done";
  }
  return result;
}

/** The resume's outcome (an internal event in the user's inbound group) for a user who is onboarding. */
export async function onboardEvent(link: LinkRow, event: InternalEvent, deps: OnboardDeps): Promise<string> {
  const now = (deps.now ?? (() => new Date()))();
  const state = readState(link.state);
  if (event.internal === "feed_ready") return feedReady(link, state, deps, now);
  if (!state?.onboard) return "onboard_no_state";
  const onboard: OnboardState = { ...state.onboard, resume: event.internal === "resume_read" ? "read" : "failed" };
  const facts = await deps.facts(link.userId);
  const session: Session = { replies: [], onboard, facts, done: false };
  if (event.internal === "resume_failed") {
    session.onboard = { ...onboard, asking: "resume", sub: undefined, misses: 0 };
    const line = event.failure === "not_pdf" ? say.notPdf : event.failure === "too_big" ? say.tooBig : event.failure === "read_failed" ? say.unreadable : say.notReceived;
    session.replies.push({ text: line });
  } else if (onboard.asking === null) {
    advance(session);
    await fillFit(session, deps, link.userId);
    await end(session, deps, link.userId, link.phone, now);
  }
  // A stopped user, or one deciding on a stop, hears nothing now; the state still moves, so the next message carries on.
  const quiet = Boolean(link.optedOutAt) || state.mode === "confirm_stop";
  if (!quiet) await send(deps, { to: link.phone, userId: link.userId }, session.replies);
  const next = quiet ? { ...state, onboard: session.onboard, updatedAt: now.toISOString() } : finish(session, now);
  await deps.store.saveState(link.userId, next);
  if (session.done && !quiet) await recordDone(deps, link.userId, session, now);
  return `onboard_${event.internal}`;
}

/** Y15: the user's feed is built. A user whose onboarding ended while it built gets W8b and the first card (or W8d). */
async function feedReady(link: LinkRow, state: ConversationState | null, deps: OnboardDeps, now: Date): Promise<string> {
  if (!state?.awaitingCards || !deps.cards) return "onboard_feed_ready_ignored";
  const startedAt = state.awaitingCards;
  const rest: ConversationState = { ...state, awaitingCards: undefined };
  if (link.optedOutAt) {
    await deps.store.saveState(link.userId, { ...rest, updatedAt: now.toISOString() });
    return "onboard_feed_ready_stopped";
  }
  const [view, facts] = await Promise.all([deps.cards.view(link.userId), deps.facts(link.userId)]);
  const session: Session = { replies: [], onboard: { asking: null, startedAt }, facts, done: true };
  if (view && view.jobs.length > 0) firstCard(session, view, say.firstReady, now);
  else session.replies.push({ text: say.nothingYet(facts.firstName) });
  await send(deps, { to: link.phone, userId: link.userId }, session.replies);
  await deps.store.saveState(link.userId, session.endState ?? { ...rest, mode: "idle", updatedAt: now.toISOString() });
  if (session.firstCard) await deps.track("whatsapp_onboard_first_card", link.userId, `seconds:${secondsSince(startedAt, now)}`).catch(() => undefined);
  return session.firstCard ? "onboard_first_card" : "onboard_nothing_yet";
}

/**
 * The nudge's reminder (TDD 4.4 "Silence"): two hours after the user's last message with a step open, once per onboarding
 * (`whatsapp_onboarding_reminders`), only while the 24-hour window is open and outside the quiet hours. True when sent.
 */
export async function remindIfDue(link: LinkRow, deps: OnboardDeps, now: Date): Promise<boolean> {
  if (link.optedOutAt || !link.lastInboundAt) return false;
  const state = readState(link.state);
  const onboard = state?.onboard;
  if (!state || state.mode !== "onboard" || !onboard?.asking) return false;
  if ((onboard.remindedAt ? 1 : 0) >= deps.rules.reminders) return false;
  const since = now.getTime() - link.lastInboundAt.getTime();
  if (since < REMIND_AFTER_MS || since >= WINDOW_MS) return false;
  if (inQuietHours(now, link.timezone, deps.rules.quietHours)) return false;
  const facts = await deps.facts(link.userId);
  await send(deps, { to: link.phone, userId: link.userId }, [{ text: say.reminder }, ask(onboard.asking, facts, onboard)]);
  await deps.store.saveState(link.userId, { ...state, onboard: { ...onboard, remindedAt: now.toISOString() }, updatedAt: state.updatedAt });
  return true;
}
