import { explainOutcome } from "@/lib/explain";
import { jobCard, parseButtonId, type CardJob } from "./cards";
import type { ReplyButton } from "./client";
import { copy } from "./copy";
import type { ConversationState } from "./state";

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
 * The ask and confirm_stop modes arrive in Y4 and Y5; a stored state in either reads as idle here.
 */

/** The deck times out after this long without a message. */
export const DECK_IDLE_MS = 30 * 60_000;

export type View = { jobs: CardJob[]; total: number; released: number; more: boolean };
export type ApplyOutcome =
  | { ok: true; applicationId: string }
  | { ok: false; reason: "not_found" | "already_swiped" | "profile_required" | "queue_failed" }
  | { ok: false; reason: "blocked"; rule: string };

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
};

export type Reply = { text: string; buttons?: ReplyButton[]; footer?: string };
/** Recorded by the caller (lib/funnel.ts): an Apply that started an application. */
export type FunnelNote = { step: "whatsapp_apply"; jobId: string; detail: string };
export type Turn = { replies: Reply[]; state: ConversationState; funnel: FunnelNote[] };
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

export async function converse(input: { userId: string; morningAt: string; state: ConversationState | null; message: Incoming }, deps: ConversationDeps): Promise<Turn> {
  const { userId, morningAt } = input;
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
    if (open.length === 0) return { replies: [...lead, { text: copy.endOfSet(morningAt) }], state: idle(), funnel };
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
    if (view.jobs.length === 0) return { replies: [{ text: copy.endOfSet(morningAt) }], state: idle(), funnel: [] };
    const ids = view.jobs.map((job) => job.id);
    const at = Math.min((n ?? 1) - 1, ids.length - 1);
    return { replies: [cardReply(view.jobs[at], at, ids.length)], state: inDeck(ids, at), funnel: [] };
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
        return result.rule === "max_in_flight" ? sameCard(jobId, lead) : advance(jobId, lead, []);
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
