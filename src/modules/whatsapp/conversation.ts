import { joinChoices, splitChoices } from "@/lib/choices";
import { explainOutcome } from "@/lib/explain";
import { askable, choicesOf, CODE_KEY, isMulti, jobCard, matchChoices, matchOption, parseAskId, parseButtonId, plain, question, readCode, type AskQuestion, type CardJob, type QuestionMessage } from "./cards";
import type { ListRow, ReplyButton } from "./client";
import { consentStep } from "./consent";
import { copy } from "./copy";
import type { ConversationState } from "./state";
import type { ConsentPatch } from "./store";

/**
 * Phase Y, Y3 (docs/whatsapp/TDD.md 4.1 item 4, 4.4 idle and deck): the state machine, as a pure function. Given the user's
 * stored state and one inbound message it returns the messages to send, the state to store and what to record; everything it
 * needs from outside (today's set, Apply, Skip, the clock) comes in through `ConversationDeps`, so it is tested offline with
 * stubs (scripts/whatsapp-test.ts) and the worker binds the real ones (worker.ts). It never touches Playwright, Graph or the database.
 *
 *   idle: "jobs", "show me", "more" or a digit starts the deck from today's set.
 *   deck: Apply, Skip and More act on the card on screen (or on the card a button names); the next unswiped card follows;
 *         nothing left says so and goes back to idle; 30 minutes without a message goes back to idle (the card is not resent).
 *
 *   ask (Y4, TDD 4.4): one question of a paused application on screen. A tap or a typed reply is the answer, saved as the
 *         user's own through the same function the app's answers route calls (`asks.save`); the next question follows, the
 *         last resumes the run. A deck in progress is parked beside it and comes back after. See the ask block in `converse`.
 *
 *   confirm_stop (Y5, TDD 4.4): stop, start and pause run first, before an open question, in consent.ts (code, never a
 *         model); their change to the link (`optedOutAt`, `pausedUntil`) comes back in `Turn.link` for the caller to write.
 */

/** The deck times out after this long without a message. */
export const DECK_IDLE_MS = 30 * 60_000;

export type View = { jobs: CardJob[]; total: number; released: number; more: boolean };
export type ApplyOutcome =
  | { ok: true; applicationId: string }
  | { ok: false; reason: "not_found" | "already_swiped" | "profile_required" | "queue_failed" }
  | { ok: false; reason: "blocked"; rule: string };

/** How long a parked deck is worth coming back to after the questions; older, the chat goes idle instead. */
export const PARKED_DECK_MS = 3 * 3600_000;
/** An ask older than this no longer holds the next question back (the user stopped answering it). */
export const ASK_HOLD_MS = 24 * 3600_000;

/** One application waiting on the user, as the chat needs it. */
export type AskInfo = { applicationId: string; company: string; title: string; questions: AskQuestion[]; link: string };

export type AskDeps = {
  /** The application's waiting questions; null when it no longer waits (answered, finished or cancelled in the app). */
  load(userId: string, applicationId: string): Promise<AskInfo | null>;
  /** The oldest other application waiting on the user (TDD 4.4: two asks at once go oldest first). */
  next(userId: string, except: string[]): Promise<AskInfo | null>;
  /**
   * `submitAnswers` (modules/answers), via whatsapp, source user. `answer` absent: nothing to save (an optional question
   * skipped). `last`: the run resumes, releasing other applications waiting on `releaseKeys`.
   */
  save(input: { userId: string; applicationId: string; key: string; question: string; answer?: string; last: boolean; releaseKeys: string[] }): Promise<"ok" | "not_waiting" | "failed">;
  /** Pay, notice, authorization, sponsorship, relocation (config/rules.json sensitive_keys_never_ai): acknowledged with "Saved." only. */
  isSensitive(key: string): boolean;
};

export type ConversationDeps = {
  now: () => Date;
  /** Today's released jobs still open to the user, in set order (`dailyView`); null when there is no set. */
  loadView(userId: string): Promise<View | null>;
  /** `releaseMore(userId, from)`: the next batch of the set, when the released ones are all swiped. */
  releaseMore(userId: string, from: number): Promise<View | null>;
  /** `swipeRight`: the app's one place for every rule. */
  apply(userId: string, jobId: string): Promise<ApplyOutcome>;
  /** The left-swipe path of POST /api/swipes: a Swipe row (direction left, the family). */
  skip(userId: string, jobId: string): Promise<"ok" | "already_swiped" | "not_found">;
  describeJob(jobId: string): Promise<{ id: string; title: string; company: string } | null>;
  /** The page "More" links to. */
  jobUrl(job: { id: string; title: string; company: string }): string;
  /** Y4: the questions of paused applications. Left out (Y3's tests), an ask in the state reads as idle. */
  asks?: AskDeps;
};

export type Reply = { text: string; buttons?: ReplyButton[]; footer?: string; list?: { label: string; rows: ListRow[] }; applicationId?: string };
/** Recorded by the caller (lib/funnel.ts): an Apply that started an application; an ask answered in the chat (jobId `ask:<applicationId>`). */
export type FunnelNote = { step: "whatsapp_apply" | "whatsapp_answer" | "whatsapp_agent"; jobId: string; detail: string };
export type Turn = { replies: Reply[]; state: ConversationState; funnel: FunnelNote[]; link?: ConsentPatch };
export type Incoming = { kind: string; text?: string; payload?: string };

type Action = { type: "show"; n?: number } | { type: "more" | "apply" | "skip"; jobId?: string } | { type: "apply_all" } | { type: "unknown" };

const words = (text: string | undefined) => (text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The plain-word rules (TDD 4.1 item 6, the few Y3 needs); a button tap names its job in its id, so it is never ambiguous. */
export function interpret(message: Incoming): Action {
  if (message.kind === "button") {
    const tapped = parseButtonId(message.payload);
    if (tapped) return { type: tapped.action, jobId: tapped.jobId };
    if (message.payload === copy.showMe.id) return { type: "show" };
  } else if (message.kind !== "text") {
    return { type: "unknown" };
  }
  const text = words(message.text);
  if (/^(jobs?|show me|show|show me jobs|today|todays jobs|more jobs)$/.test(text)) return { type: "show" };
  if (/^\d{1,2}$/.test(text) && Number(text) >= 1) return { type: "show", n: Number(text) };
  if (/^more$/.test(text)) return { type: "more" };
  if (/^apply (to )?(all|every|everything)( of them)?$|^apply them all$/.test(text)) return { type: "apply_all" };
  if (/^(apply( now| this| this one| it| here)?|yes)$/.test(text)) return { type: "apply" };
  if (/^(skip( this| this one| it)?|next|pass)$/.test(text)) return { type: "skip" };
  return { type: "unknown" };
}

/** A question message as a reply the chat sends. */
export function questionReply(message: QuestionMessage, applicationId: string): Reply {
  if (message.kind === "buttons") return { text: message.text, buttons: message.buttons, ...(message.footer ? { footer: message.footer } : {}), applicationId };
  if (message.kind === "list") return { text: message.text, list: { label: message.label, rows: message.rows }, ...(message.footer ? { footer: message.footer } : {}), applicationId };
  return { text: message.text, applicationId };
}

/** The question at `at` of the application's questions, as a message. */
function questionAt(info: AskInfo, at: number): QuestionMessage {
  return question(info.questions[at], { applicationId: info.applicationId, company: info.company, role: info.title, at, of: info.questions.length, link: info.link });
}

/**
 * Entering ask for one application (TDD 4.4): its first question, and the state that has it on screen. A deck in progress
 * is parked beside it. A first question the chat cannot ask is sent as "One question needs the app" and the state is left
 * as it was (`state` null). Used by the conversation (the template's "Answer here") and by the outbox (`notifyNeedsInput`).
 */
export function openAsk(info: AskInfo, prior: ConversationState | null, now: Date): { reply: Reply; state: ConversationState | null } {
  if (info.questions.length === 0) return { reply: { text: copy.needsApp(info.link), applicationId: info.applicationId }, state: null };
  const message = questionAt(info, 0);
  if (message.kind === "app") return { reply: questionReply(message, info.applicationId), state: null };
  const parked = prior?.deck && (prior.mode === "deck" || prior.mode === "ask") ? prior.deck : undefined;
  return {
    reply: questionReply(message, info.applicationId),
    state: {
      mode: "ask",
      ...(parked ? { deck: parked } : {}),
      // Y6: the agent's memory stays beside the question (the answer itself is never written to it).
      ...(prior?.history ? { history: prior.history } : {}),
      ask: { applicationId: info.applicationId, kind: message.kind === "code" ? "code" : "answers", index: 0, keys: info.questions.map((q) => q.key), answered: [], misses: 0 },
      updatedAt: now.toISOString(),
    },
  };
}

/**
 * The application to ask next: `first` if given, else the oldest waiting one not in `except`, passing over any whose first
 * question the chat cannot ask (a file to upload), each named in `notes` so the user knows why it stays paused. At most 5
 * are looked at. 5 Dec (owner): a photo question first in line no longer stops every other question behind it.
 */
export async function nextAskable(asks: AskDeps, userId: string, first: AskInfo | null, except: string[]): Promise<{ info: AskInfo | null; notes: Reply[] }> {
  const seen = [...except];
  const notes: Reply[] = [];
  let info = first ?? (await asks.next(userId, seen));
  for (let looked = 0; info && looked < 5; looked += 1) {
    const head = info.questions[0];
    if (head && askable(head)) return { info, notes };
    if (head) notes.push({ text: copy.fileNeeded(plain(info.company, 60), plain(head.label || "a file", 60)), applicationId: info.applicationId });
    seen.push(info.applicationId);
    info = await asks.next(userId, seen);
  }
  return { info: null, notes };
}

const sameKeys = (a: string[], b: string[]) => a.length === b.length && a.every((key, index) => key === b[index]);
/** Words that skip a question, and words that leave it for later (it stays waiting in the app). */
const SKIP = /^(skip|skip it|skip this|pass|i dont know|i don t know|dont know|don t know|idk|no idea|not sure)$/;
const LATER = /^(later|not now|cancel|stop asking)$/;

export type ConverseInput = {
  userId: string;
  morningAt: string;
  state: ConversationState | null;
  message: Incoming;
  /** Y5: the link's consent, for stop, start and pause (consent.ts). Left out (Y3's and Y4's tests), the user has not stopped. */
  optedOutAt?: Date | null;
  pausedUntil?: Date | null;
  timezone?: string;
};

/** One inbound message: consent first (stop, start, pause; consent.ts), then the ask, the deck and idle. */
export async function converse(input: ConverseInput, deps: ConversationDeps): Promise<Turn> {
  const consent = consentStep({
    state: input.state,
    message: input.message,
    optedOutAt: input.optedOutAt ?? null,
    pausedUntil: input.pausedUntil ?? null,
    morningAt: input.morningAt,
    timezone: input.timezone ?? "Asia/Kolkata",
    now: deps.now(),
  });
  if (consent.turn) return consent.turn;
  const turn = await flow(input, deps);
  return consent.link ? { ...turn, link: { ...consent.link, ...turn.link } } : turn;
}

async function flow(input: ConverseInput, deps: ConversationDeps): Promise<Turn> {
  const { userId } = input;
  const now = deps.now();
  const stamp = now.toISOString();
  // A deck left alone for 30 minutes is idle: nothing is resent, the next "jobs" starts from the first unswiped.
  const prior = input.state?.mode === "deck" && input.state.deck && now.getTime() - Date.parse(input.state.updatedAt) <= DECK_IDLE_MS ? input.state.deck : null;
  const knownIds = prior?.jobIds ?? [];
  const current = prior ? prior.jobIds[prior.at] : undefined;

  const idle = (): ConversationState => ({ mode: "idle", updatedAt: stamp });
  const inDeck = (jobIds: string[], at: number): ConversationState => ({ mode: "deck", deck: { jobIds, at, shownAt: stamp }, updatedAt: stamp });
  const cardReply = (job: CardJob, at: number, of: number): Reply => {
    const card = jobCard(job, { at, of });
    return { text: card.text, buttons: card.buttons, footer: card.footer };
  };

  /** Today's open jobs; when the released ones are all swiped and more are held back, the next batch is released. */
  async function openView() {
    const view = await deps.loadView(userId);
    if (view && view.jobs.length === 0 && view.more) return (await deps.releaseMore(userId, view.released)) ?? view;
    return view;
  }

  /** `lead`, then the first open job other than `after` (the one just handled), or the end of the set. */
  async function advance(after: string, lead: Reply[], funnel: FunnelNote[]): Promise<Turn> {
    const view = await openView();
    const open = (view?.jobs ?? []).filter((job) => job.id !== after);
    if (open.length === 0) return { replies: [...lead, { text: copy.endOfSet() }], state: idle(), funnel };
    const ids = [...knownIds, ...open.map((job) => job.id).filter((id) => !knownIds.includes(id))];
    return { replies: [...lead, cardReply(open[0], ids.indexOf(open[0].id), ids.length)], state: inDeck(ids, ids.indexOf(open[0].id)), funnel };
  }

  /** `lead`, then the card of this job again (More, a busy queue, an answer that is not a button); the next one when it is gone. */
  async function sameCard(jobId: string, lead: Reply[]): Promise<Turn> {
    const view = await deps.loadView(userId);
    const job = view?.jobs.find((candidate) => candidate.id === jobId);
    if (!job) return advance(jobId, lead, []);
    const ids = knownIds.includes(jobId) ? [...knownIds] : [...knownIds, jobId];
    return { replies: [...lead, cardReply(job, ids.indexOf(jobId), ids.length)], state: inDeck(ids, ids.indexOf(jobId)), funnel: [] };
  }

  async function startDeck(n?: number): Promise<Turn> {
    const view = await openView();
    if (!view || view.total === 0) return { replies: [{ text: copy.noSet() }], state: idle(), funnel: [] };
    if (view.jobs.length === 0) return { replies: [{ text: copy.endOfSet() }], state: idle(), funnel: [] };
    const ids = view.jobs.map((job) => job.id);
    const at = Math.min((n ?? 1) - 1, ids.length - 1);
    return { replies: [cardReply(view.jobs[at], at, ids.length)], state: inDeck(ids, at), funnel: [] };
  }

  // ---- ask (Y4): a question of a paused application on screen, or the tap that opens one.
  const asks = deps.asks;
  const message = input.message;
  const tap = message.kind === "button" || message.kind === "list" ? parseAskId(message.payload) : null;
  const asking = input.state?.mode === "ask" && input.state.ask ? input.state : null;
  if (asks && (asking || tap)) {
    const priorState = input.state;
    /** The parked deck, while it is fresh enough to come back to. */
    const parked = priorState?.deck && now.getTime() - Date.parse(priorState.deck.shownAt) <= PARKED_DECK_MS ? priorState.deck : null;
    const keep = (): ConversationState => (priorState ? { ...priorState, updatedAt: stamp } : idle());

    /** Opens the ask of `info` after `lead`; a first question the chat cannot ask leaves the state as it was. */
    const begin = (info: AskInfo, lead: Reply[], from: ConversationState | null, funnel: FunnelNote[] = []): Turn => {
      const opened = openAsk(info, from, now);
      return { replies: [...lead, opened.reply], state: opened.state ?? (from ? { ...from, updatedAt: stamp } : idle()), funnel };
    };

    /** The parked deck again: the card that was on screen if it is still open, else the next open one. */
    const resumeDeck = async (deck: NonNullable<ConversationState["deck"]>, lead: Reply[], funnel: FunnelNote[]): Promise<Turn> => {
      const view = await openView();
      const open = view?.jobs ?? [];
      if (open.length === 0) return { replies: lead, state: idle(), funnel };
      const job = open.find((candidate) => candidate.id === deck.jobIds[deck.at]) ?? open[0];
      const ids = [...deck.jobIds, ...open.map((candidate) => candidate.id).filter((id) => !deck.jobIds.includes(id))];
      const at = ids.indexOf(job.id);
      return { replies: [...lead, { text: copy.backToJobs() }, cardReply(job, at, ids.length)], state: inDeck(ids, at), funnel };
    };

    /** The ask is over (answered, done in the app, sent to the app): the next waiting application's question, else the parked deck, else idle. */
    const finish = async (applicationId: string, lead: Reply[], funnel: FunnelNote[] = [], nextAsk = true): Promise<Turn> => {
      const found = nextAsk ? await nextAskable(asks, userId, null, [applicationId]) : { info: null, notes: [] };
      const said = [...lead, ...found.notes];
      if (found.info) return begin(found.info, said, parked ? { mode: "deck", deck: parked, updatedAt: stamp } : null, funnel);
      if (parked) return resumeDeck(parked, said, funnel);
      return { replies: said, state: idle(), funnel };
    };

    // The template's "Answer here", or an answer tapped on an older message while no ask is open: that application's ask.
    if (tap && (tap.type === "start" || !asking)) {
      const info = await asks.load(userId, tap.applicationId);
      if (!info) return { replies: [{ text: copy.doneInApp() }], state: keep(), funnel: [] };
      const from = priorState?.mode === "ask" || (priorState?.mode === "deck" && parked) ? priorState : null;
      return begin(info, [], from);
    }

    if (asking?.ask) {
      const ask = asking.ask;
      const info = await asks.load(userId, ask.applicationId);
      // Answered, finished or cancelled in the app meanwhile.
      if (!info) return finish(ask.applicationId, [{ text: copy.doneInApp() }]);
      // The application asks something else now (a new prompt): ask afresh.
      if (!sameKeys(info.questions.map((q) => q.key), ask.keys) || !info.questions[ask.index]) return begin(info, [], asking);
      const onScreen = (): Reply => questionReply(questionAt(info, ask.index), info.applicationId);
      // A tap on another application's older question: this one stays on screen.
      // A tap on a parked job card (Apply, Skip, More) or the digest's Show me: the question comes first, not counted as a miss.
      if ((tap && tap.applicationId !== ask.applicationId) || (message.kind === "button" && !tap)) return { replies: [onScreen()], state: keep(), funnel: [] };

      const current = info.questions[ask.index];
      const company = plain(info.company, 60);
      const isCode = current.key === CODE_KEY;
      const options = choicesOf(current);
      const multi = isMulti(current) && options.length > 0;
      const typed = message.kind === "text" ? (message.text ?? "").trim() : "";
      const folded = words(typed);

      if (message.kind === "text" && LATER.test(folded)) return finish(ask.applicationId, [{ text: copy.later(info.link) }], [], false);

      /** A reply that does not fit: once more with `lead` (and the question again when `again`), the second time to the app. */
      const miss = async (lead: string, again: boolean): Promise<Turn> => {
        const misses = (ask.misses ?? 0) + 1;
        if (misses >= 2) return finish(ask.applicationId, [{ text: copy.missToApp(info.link) }]);
        return { replies: [{ text: lead }, ...(again ? [onScreen()] : [])], state: { ...asking, ask: { ...ask, misses }, updatedAt: stamp }, funnel: [] };
      };

      /** Saves one answer (none, for a skip) and moves on: the next question, or the run resumed and the ask over. */
      const take = async (answer: string | undefined, ack: string | null): Promise<Turn> => {
        const last = ask.index >= info.questions.length - 1;
        const answered = answer !== undefined ? [...(ask.answered ?? []), current.key] : (ask.answered ?? []);
        const saved = await asks.save({ userId, applicationId: ask.applicationId, key: current.key, question: current.label || current.key, answer, last, releaseKeys: answered });
        if (saved === "not_waiting") return finish(ask.applicationId, [{ text: copy.doneInApp() }]);
        if (saved === "failed") return { replies: [{ text: copy.notSaved(info.link) }], state: keep(), funnel: [] };
        const lead = ack ? [{ text: ack }] : [];
        if (last) {
          const funnel: FunnelNote[] = answered.length > 0 ? [{ step: "whatsapp_answer", jobId: `ask:${ask.applicationId}`, detail: ask.kind }] : [];
          return finish(ask.applicationId, [...lead, { text: isCode ? copy.codeTaken(company) : copy.carryOn(company) }], funnel);
        }
        const nextIndex = ask.index + 1;
        const next = questionAt(info, nextIndex);
        // A later question the chat cannot ask (a file, a date): the answers so far are kept, the rest is the app's.
        if (next.kind === "app") return finish(ask.applicationId, [...lead, questionReply(next, ask.applicationId)]);
        return { replies: [...lead, questionReply(next, ask.applicationId)], state: { ...asking, ask: { ...ask, index: nextIndex, answered, misses: 0 }, updatedAt: stamp }, funnel: [] };
      };

      if (tap?.type === "skip" || (message.kind === "text" && SKIP.test(folded))) {
        if (isCode || current.required) return { replies: [{ text: copy.skipRequired(info.link) }], state: keep(), funnel: [] };
        return take(undefined, copy.skipped());
      }

      if (isCode) {
        const code = message.kind === "text" ? readCode(typed) : null;
        return code ? take(code, null) : miss(copy.codeBad(company), false);
      }

      // The answer: the tapped option, an option the words name, or the words themselves.
      let answer: string | null = null;
      if (tap?.type === "option") answer = options[tap.index] ?? null;
      else if (message.kind === "text" && typed) {
        // Select all that apply: every choice named, stored one per line (lib/choices.ts).
        if (multi) {
          const picked = matchChoices(options, typed);
          answer = picked ? joinChoices(picked) : null;
        }
        else if (options.length > 0) answer = matchOption(options, typed);
        else if (typed.length > 2000) return miss(copy.tooLong(), false);
        else answer = typed;
      }
      if (!answer) return miss(multi ? copy.writeNumbers() : options.length > 0 ? copy.pickOne() : copy.writeIt(), true);
      // Never echoed back in full: a sensitive answer is only "Saved."; an option is named (the form's own words), typed text is not.
      const ack = asks.isSensitive(current.key) ? copy.saved() : options.length > 0 ? copy.gotIt(plain(splitChoices(answer).join(", "), 60)) : copy.gotIt();
      return take(answer, ack);
    }
  }

  const action = interpret(input.message);
  switch (action.type) {
    case "show":
      return startDeck(action.n);

    case "more": {
      const jobId = action.jobId ?? current;
      // A bare "more" with no card on screen is "jobs".
      if (!jobId) return startDeck();
      const job = await deps.describeJob(jobId);
      return job ? sameCard(jobId, [{ text: deps.jobUrl(job) }]) : advance(jobId, [], []);
    }

    case "skip": {
      const jobId = action.jobId ?? current;
      if (!jobId) return { replies: [{ text: copy.unknown() }], state: idle(), funnel: [] };
      await deps.skip(userId, jobId);
      return advance(jobId, [], []);
    }

    case "apply": {
      const jobId = action.jobId ?? current;
      if (!jobId) return { replies: [{ text: copy.unknown() }], state: idle(), funnel: [] };
      const result = await deps.apply(userId, jobId);
      if (result.ok) {
        const job = await deps.describeJob(jobId);
        return advance(jobId, [{ text: copy.applying(job?.company ?? "this job") }], [{ step: "whatsapp_apply", jobId, detail: result.applicationId }]);
      }
      if (result.reason === "blocked") {
        const words = explainOutcome("blocked", result.rule);
        const lead = [{ text: copy.blocked(words.headline, words.next) }];
        // A full queue saved nothing: the card stays to try again; every other rule moves on.
        return result.rule === "max_in_flight" || result.rule === "free_plan_daily_limit" ? sameCard(jobId, lead) : advance(jobId, lead, []);
      }
      if (result.reason === "profile_required") {
        const words = explainOutcome("blocked", "profile_required");
        return { replies: [{ text: copy.blocked(words.headline, words.next) }], state: idle(), funnel: [] };
      }
      if (result.reason === "queue_failed") return sameCard(jobId, [{ text: copy.tryAgain() }]);
      // Already swiped (in the app, say) or gone: no fuss, the next card.
      return advance(jobId, [], []);
    }

    case "apply_all":
      return current ? sameCard(current, [{ text: copy.applyAll() }]) : { replies: [{ text: copy.applyAll() }], state: idle(), funnel: [] };

    default:
      // Words we have no rule for: the card again while a deck is open, the help line otherwise (the model's intent step is Y5).
      return current ? sameCard(current, []) : { replies: [{ text: copy.unknown() }], state: idle(), funnel: [] };
  }
}
