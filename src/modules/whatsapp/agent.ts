import { buildFacts, type BuiltFacts, type FactsDeps } from "./agent-context";
import { AGENT_SYSTEM_PROMPT, agentOutputSchema, agentUserPrompt, type AgentAction, type AgentActionType, type AgentOutput } from "./agent-prompt";
import { buttonId, jobCard, type CardJob } from "./cards";
import { consentStep, dayWords, readConsentWord } from "./consent";
import { converse, DECK_IDLE_MS, interpret, nextAskable, openAsk, type ConversationDeps, type ConverseInput, type FunnelNote, type Incoming, type Reply, type Turn, type View } from "./conversation";
import { copy } from "./copy";
import { isMorningTime, MAX_PAUSE_DAYS } from "./schedule";
import { liveHistory, remember, type ConversationState, type DeckFilter, type HistoryEntry } from "./state";

/**
 * Phase Y, Y6 (docs/whatsapp/TDD.md 4.14): the conversational agent. **The model talks, the code acts.**
 *
 *   1. Fast path, never the model: button and list taps, the words the rules already know ("jobs", a digit, "apply", "skip",
 *      "more", "apply to all"), the consent words (stop, start, pause; consent.ts), the STOP confirmation, and every message
 *      while a question is open (ask mode: the message is the answer, saved as typed; conversation.ts).
 *   2. Past `whatsapp_model_calls_per_user_per_day`: rules only (conversation.ts) and the app link.
 *   3. Otherwise one `callJson` (lib/llm.ts, Vertex gemini-2.5-flash) with the facts of agent-context.ts, the last turns and
 *      the message; the typing dots are already on (chat.ts calls `markRead` with typing before this runs). It returns a
 *      reply and at most one proposed action. A timeout (WHATSAPP_AGENT_TIMEOUT_MS), an error or a reply that fails the
 *      schema gives the fixed help line; the conversation never stops.
 *   4. The code checks the proposal and carries it out through the conversation's own paths (`swipeRight` for Apply, the
 *      left-swipe path for Skip, the settings code and its bounds), so every rule and event of the app applies. A ref the
 *      facts did not list is refused (`agent_refused`); the outcome line is the code's, appended to the reply. A reply that
 *      names a company, role or number the facts (or the user) did not is replaced by the help line.
 *
 * Pure like conversation.ts: the model, the loaders and the settings come in through `AgentDeps`, so scripts/whatsapp-test.ts
 * runs it with a stubbed model. Nothing here logs the user's text or the reply.
 */

export const DEFAULT_AGENT_TIMEOUT_MS = 8000;

/** WHATSAPP_AGENT_TIMEOUT_MS, else 8 s. */
export function agentTimeoutMs() {
  const value = Number(process.env.WHATSAPP_AGENT_TIMEOUT_MS);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : DEFAULT_AGENT_TIMEOUT_MS;
}

export type AgentTrace = {
  path: "fast" | "cap" | "model" | "fallback";
  action?: AgentActionType;
  refused?: "unknown_job" | "unknown_application" | "apply_all" | "not_named" | "bad_setting";
  replaced?: boolean;
  /** The word that failed the reply check (the eval prints it for a miss; never logged in production). */
  ungrounded?: string;
  fallback?: "timeout" | "error" | "schema";
  jobId?: string;
  applicationId?: string;
};

export type AgentDeps = {
  /** One `callJson` with `agentOutputSchema` (worker.ts); a stub in the tests. Its result is checked against the schema again here. */
  model(system: string, user: string, options: { timeoutMs: number }): Promise<unknown>;
  facts: FactsDeps;
  /** Counts one model call against `whatsapp_model_calls_per_user_per_day`; false when the day's calls are spent. */
  allowModelCall(userId: string): Promise<boolean>;
  /** The settings code (schedule.ts changeSettings) with its bounds. */
  updateSettings(userId: string, patch: { morningAt?: string; dropsPerDay?: number }): Promise<"ok" | "no_link" | "invalid">;
  /** whatsapp_drops_per_day: the most a user may ask for. */
  maxDropsPerDay: number;
  timeoutMs?: number;
  /** A kind of event, never a text ("agent_refused:unknown_job"). */
  warn?: (what: string) => void;
  /** What the agent decided (the eval and the tests read it). */
  trace?: (trace: AgentTrace) => void;
};

export type AgentInput = ConverseInput & { dropsPerDay: number };

class AgentTimeout extends Error {}
class AgentSchemaError extends Error {}

const fold = (text: string | null | undefined) => (text ?? "").toLowerCase().replace(/[^a-z0-9ऀ-ॿ]+/g, " ").trim();

/** "apply to all of them", "sab pe apply kar do": one real application per tap, so never (TDD 11 item 5). */
const ALL = /\b(all|every|everything|each|sab|sabhi|saare|sare|sabko|sabpe|sab pe)\b|सब|सभी/;

/** Whether this message goes to the model: free text in idle or deck that no rule already answers. */
export function forModel(input: ConverseInput, conversation: Pick<ConversationDeps, "asks">) {
  const message = input.message;
  if (message.kind !== "text" || !(message.text ?? "").trim()) return false;
  const mode = input.state?.mode;
  if (mode === "confirm_stop") return false;
  // An open question: the message is its answer (TDD 4.4 ask). Without the ask loaders an ask reads as idle (Y3's tests).
  if (mode === "ask" && input.state?.ask && conversation.asks) return false;
  const word = readConsentWord(message);
  // stop, start, pause: consent, by code. A bare yes or no means something only while a STOP waits (handled above).
  if (word && word.type !== "yes" && word.type !== "no") return false;
  return interpret(message).type === "unknown";
}

/** The deck of this session when it is still open (30 minutes), else null. */
function openDeck(state: ConversationState | null, now: Date) {
  if (state?.mode !== "deck" || !state.deck) return null;
  return now.getTime() - Date.parse(state.updatedAt) <= DECK_IDLE_MS ? state.deck : null;
}

// ---- the session filter ("only remote ones", "Bangalore wali jobs")

const PLACE_ALIASES = [
  ["bangalore", "bengaluru", "blr"],
  ["gurgaon", "gurugram"],
  ["mumbai", "bombay"],
  ["delhi", "new delhi", "ncr"],
  ["chennai", "madras"],
  ["kolkata", "calcutta"],
  ["hyderabad", "hyd"],
];

function placeWords(place: string) {
  const wanted = fold(place);
  return PLACE_ALIASES.find((group) => group.includes(wanted)) ?? [wanted];
}

export function matchesFilter(job: CardJob, filter: DeckFilter) {
  const location = fold(job.location);
  if (filter.remote && !(job.remoteType === "remote" || location.includes("remote"))) return false;
  if (filter.place && !placeWords(filter.place).some((word) => location.includes(word))) return false;
  if (filter.track) {
    const track = fold(filter.track);
    if (!(fold(job.track).includes(track) || fold(job.title).includes(track))) return false;
  }
  return true;
}

function cleanFilter(filter: AgentAction["filter"]): DeckFilter | null {
  if (!filter) return null;
  const clean: DeckFilter = {
    ...(filter.remote ? { remote: true } : {}),
    ...(filter.place && fold(filter.place) ? { place: filter.place.trim().slice(0, 60) } : {}),
    ...(filter.track && fold(filter.track) ? { track: filter.track.trim().slice(0, 60) } : {}),
  };
  return Object.keys(clean).length > 0 ? clean : null;
}

/** The conversation's loaders with today's set narrowed by the session filter. Nothing more is released for a filter. */
function narrowed(conversation: ConversationDeps, filter: DeckFilter | null): ConversationDeps {
  if (!filter) return conversation;
  const narrow = (view: View | null): View | null => {
    if (!view) return view;
    const jobs = view.jobs.filter((job) => matchesFilter(job, filter));
    return { ...view, jobs, more: jobs.length > 0 && view.more };
  };
  return {
    ...conversation,
    loadView: async (userId) => narrow(await conversation.loadView(userId)),
    releaseMore: async (userId, from) => narrow(await conversation.releaseMore(userId, from)),
  };
}

// ---- the reply check (TDD 4.14: "a cheap check, not a second model call")

/**
 * Words a reply may use without the facts naming them: plain English and Hinglish, the days and months, the app's own words
 * and the common spellings of Indian cities. Anything else that looks like a name (a capitalised word, or a word in *bold*)
 * must appear in the facts, the conversation or the user's own message.
 */
const COMMON = new Set(
  `a about above after again ago all also always am an and another any anything app apply applying applied application applications are as ask asked asking at away back be because been before being below best better between both but by can cannot can't card check choose come company could cover day days did do does doing done don't down each else email even every everything feel few find fine first fit fits fitting for form found from full get gets getting give glad go going good got great had has have having he hello help her here hey hi him his how i i'd i'll i'm i've if in info information instead interested into is it it's its job jobs just keep kind know last later least left less let let's like link list little long look looking lot made make many may maybe me message messages mind more morning most much must my need needs new next nice no none not nothing now of off ok okay on once one only open or other others our out over own page part pause paused perfect place please post posting profile question questions quite rather ready really reason resume right role roles said same say says see seen send sent set settings she should show shown since skip skipped so some something soon sorry start started status still stop such sure take tap tell than thank thanks that that's the their them then there there's these they thing things think this those though through time to today today's tomorrow too try two under understand until up update us use very wait waiting want wants was way we we'll well were what what's when where whether which while who why will with without won't work working would write yes yesterday yet you you'd you'll you're your yours yourself
  welcome sounds noted alright anytime cheers hope wish luck happy shall might ought answer answers answered reply details detail note means mean meant usually currently already ahead along around below besides either neither except instead nor per via whose whom yours ours hers theirs
  monday tuesday wednesday thursday friday saturday sunday mon tue wed thu fri sat sun january february march april june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec
  swipeapply whatsapp agent remote hybrid onsite office strong stretch fit match experience years year hours hour minutes minute week weeks drop drops
  india bangalore bengaluru mumbai bombay delhi ncr gurgaon gurugram noida pune hyderabad chennai kolkata ahmedabad jaipur kochi
  english hindi hinglish
  haan han ha nahi nahin na hai hain ho hoga hogi tha thi the aap aapke aapki aapka aapko apna apne apni main mein mujhe mera meri mere hum hamare kya kyun kyunki kaise kab kahan kaun kitna kitni kitne yeh ye woh wo is us iss uss isko usko abhi aaj kal par pe se ko ka ki ke ek do teen aur ya bhi toh to sirf bas wala wali wale jo jab tak liye lie chahiye chahte chahti dikhao dikha dikhata dekho dekhiye batao bataiye bata theek thik accha acha achha shukriya dhanyavaad namaste ji sab sabhi saare kuch koi naya nayi naye agla agli agle pichla pichli dusra dusri doosra lekin magar matlab samajh pata nahi zaroor zarur bilkul chalo chaliye karo kariye karna karte karta karti kar raha rahi rahe diya di gaya gayi gaye hua hui hue mil milega milegi naukri naukriyan kaam company
  har baar ekdum kripya aapne humne maine tum tumhe tumhara wahi yahi waise aise kaisa kaisi jaise phir fir pehle baad saath bina andar kyonki isliye ne hi bhi mat unka unki unke inka kisi kis karenge karunga karungi karega karegi sakta sakti sakte dekhte dekhenge bhejo bhej bhejna bhejunga bhejenge bataunga bataungi batata chahenge lagta lagti lagega badhiya sahi galat zyada kam thoda bahut bohot jaldi der din hafte hafta mahina ghanta subah shaam raat parso roz rozana sawaal jawab wapas shuru band ruko rukiye dijiye lijiye boliye likhiye dekhte hain rahega rahegi wala`.split(/\s+/),
);

const DEVANAGARI_DIGITS = /[०-९]/g;
const asciiDigits = (text: string) => text.replace(DEVANAGARI_DIGITS, (digit) => String(digit.charCodeAt(0) - 0x0966));

/** Every number and name-like word in the reply appears in `sources` (the facts, the conversation, the user's message). */
export function groundedReply(reply: string, sources: string[]): boolean {
  return ungrounded(reply, sources) === null;
}

/** The first number or name-like word of the reply that `sources` do not have, or null (the eval prints it for a miss). */
export function ungrounded(reply: string, sources: string[]): string | null {
  const hay = asciiDigits(sources.join("\n"));
  const numbers = new Set((hay.match(/\d+/g) ?? []).map((n) => String(Number(n))));
  for (const n of asciiDigits(reply).match(/\d+/g) ?? []) if (!numbers.has(String(Number(n)))) return n;

  const hayWords = new Set(hay.toLowerCase().split(/[^a-z0-9&ऀ-ॿ]+/).filter(Boolean));
  const bold = new Set(
    [...reply.matchAll(/\*([^*\n]+)\*/g)].flatMap((match) => match[1].toLowerCase().split(/[^a-z0-9&]+/)).filter(Boolean),
  );
  for (const raw of reply.split(/[^A-Za-z0-9&']+/)) {
    const word = raw.replace(/'s$|'$/i, "").replace(/^'/, "");
    if (word.length < 2 || /^\d+$/.test(word)) continue;
    const lower = word.toLowerCase();
    if (!/^[A-Z]/.test(word) && !bold.has(lower)) continue;
    if (COMMON.has(lower) || hayWords.has(lower)) continue;
    // "Razorpay's" was split on the apostrophe above; "it's" and the like are common words.
    if (lower.includes("'") && COMMON.has(lower.split("'")[0])) continue;
    return word;
  }
  return null;
}

/** J3 or A2 in a reply (the prompt says never; a slip is mended) becomes the company's name. */
function unref(reply: string, built: BuiltFacts) {
  return reply.replace(/\b([JA])(\d{1,2})\b/g, (whole, kind: string, n: string) => {
    const name = kind === "J" ? built.jobs.get(`J${n}`)?.company : built.applications.get(`A${n}`)?.company;
    return name ? `*${name}*` : whole;
  });
}

/**
 * The agent speaks as "I" (5 Dec: the model copied the app's "Your agent needs an answer from you" from the facts). "Your
 * agent needs / has / is / will" becomes "I need / have / am / will"; any other "your agent" or "the agent" becomes "I".
 */
export function firstPerson(reply: string) {
  const verbs: Record<string, string> = { needs: "need", has: "have", is: "am", was: "was", will: "will", can: "can", applies: "apply", sends: "send", "can't": "can't", "couldn't": "couldn't" };
  return reply
    .replace(/\b(your|the) agent's\b/gi, "my")
    .replace(/\b(your|the) agent (needs|has|is|was|will|can|applies|sends|can't|couldn't)\b/gi, (_whole, _who: string, verb: string) => `I ${verbs[verb.toLowerCase()] ?? verb}`)
    .replace(/\b(your|the) agent\b/gi, "I")
    .replace(/(^|[.!?]\s+)(i|my)\b/g, (_whole, lead: string, word: string) => `${lead}${word === "i" ? "I" : "My"}`);
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new AgentTimeout()), ms)))]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** One message from a linked user: the fast path, else the model, its proposal checked and carried out by code. */
export async function respond(input: AgentInput, conversation: ConversationDeps, deps: AgentDeps): Promise<Turn> {
  const now = conversation.now();
  const stamp = now.toISOString();
  const { userId } = input;
  const history = liveHistory(input.state, now);
  const deck = openDeck(input.state, now);
  const filter = deck ? (input.state?.filter ?? null) : null;
  const scoped = narrowed(conversation, filter);
  const trace = (entry: AgentTrace) => deps.trace?.(entry);

  /** The turn's state with the agent's memory beside it: the history, and the filter while the deck stays open. */
  const finish = (turn: Turn, kept: HistoryEntry[], keepFilter: DeckFilter | null): Turn => {
    const { history: _history, filter: _filter, ...rest } = turn.state;
    void _history;
    void _filter;
    const state: ConversationState = { ...rest, ...(kept.length > 0 ? { history: kept } : {}), ...(keepFilter && rest.mode === "deck" ? { filter: keepFilter } : {}) };
    return { ...turn, state };
  };

  if (!forModel(input, conversation)) {
    trace({ path: "fast" });
    return finish(await converse(input, scoped), history, filter);
  }

  // A stopped user's own message opts them back in (consent.ts), whatever the model then says.
  const consent = consentStep({
    state: input.state,
    message: input.message,
    optedOutAt: input.optedOutAt ?? null,
    pausedUntil: input.pausedUntil ?? null,
    morningAt: input.morningAt,
    timezone: input.timezone ?? "Asia/Kolkata",
    now,
  });
  if (consent.turn) return finish(consent.turn, history, filter);
  const withLink = (turn: Turn): Turn => (consent.link ? { ...turn, link: { ...consent.link, ...turn.link } } : turn);
  const note = (detail: string): FunnelNote => ({ step: "whatsapp_agent", jobId: `agent:${stamp}`, detail });
  const keep = (): ConversationState => (deck && input.state ? { ...input.state, updatedAt: stamp } : { mode: "idle", updatedAt: stamp });
  const text = (input.message.text ?? "").trim().slice(0, 2000);

  // Past the day's model calls: the rules alone, and the app link.
  if (!(await deps.allowModelCall(userId))) {
    trace({ path: "cap" });
    deps.warn?.("agent_cap");
    const turn = await converse(input, scoped);
    const replies = deck ? [{ text: copy.unknown() }, ...turn.replies] : turn.replies;
    return withLink(finish({ ...turn, replies, funnel: [...turn.funnel, note("cap")] }, history, filter));
  }

  const fallback = (kind: "timeout" | "error" | "schema"): Turn => {
    trace({ path: "fallback", fallback: kind });
    deps.warn?.(`agent_fallback:${kind}`);
    const reply = copy.unknown();
    return withLink(finish({ replies: [{ text: reply }], state: keep(), funnel: [note(`fallback:${kind}`)] }, remember(history, [{ role: "user", text }, { role: "agent", text: reply }], now), filter));
  };

  let built: BuiltFacts;
  let output: AgentOutput;
  try {
    built = await buildFacts(
      {
        userId,
        now,
        morningAt: input.morningAt,
        timezone: input.timezone ?? "Asia/Kolkata",
        dropsPerDay: input.dropsPerDay,
        maxDropsPerDay: deps.maxDropsPerDay,
        pausedUntil: input.pausedUntil ?? null,
        deck,
        filter,
      },
      conversation,
      deps.facts,
    );
    const timeoutMs = deps.timeoutMs ?? agentTimeoutMs();
    const raw = await withTimeout(deps.model(AGENT_SYSTEM_PROMPT, agentUserPrompt(built.facts, history, text), { timeoutMs }), timeoutMs);
    const parsed = agentOutputSchema.safeParse(raw);
    if (!parsed.success) throw new AgentSchemaError();
    output = parsed.data;
  } catch (error) {
    if (error instanceof AgentTimeout) return fallback("timeout");
    if (error instanceof AgentSchemaError || (error instanceof Error && /failed validation/.test(error.message))) return fallback("schema");
    return fallback("error");
  }

  const action = output.action;
  const reply = firstPerson(unref(output.reply.trim(), built));
  const sources = [JSON.stringify(built.facts), text, ...history.map((entry) => entry.text), JSON.stringify(action)];
  const offending = reply.length > 0 ? ungrounded(reply, sources) : null;
  const replaced = offending !== null;
  if (replaced) deps.warn?.("agent_reply_replaced");

  const onScreenId = deck ? deck.jobIds[deck.at] : undefined;
  const jobOf = (ref: string | undefined) => (ref ? built.jobs.get(ref.trim().toUpperCase()) : undefined);
  const cardOf = (job: CardJob, at: number, of: number): Reply => {
    const card = jobCard(job, { at, of });
    return { text: card.text, buttons: card.buttons, footer: card.footer };
  };
  /** The conversation's own path for a message (a tap on a job's button, "jobs"), with the session filter. */
  const run = (message: Incoming, scope = scoped) => converse({ ...input, message }, scope);

  type Outcome = { turn: Turn; refused?: AgentTrace["refused"]; newFilter?: DeckFilter | null; jobId?: string; applicationId?: string };
  const say = (lines: string[], state: ConversationState = keep()): Turn => ({ replies: lines.map((line) => ({ text: line })), state, funnel: [] });
  const refuse = (reason: NonNullable<AgentTrace["refused"]>, line = copy.notFound()): Outcome => {
    deps.warn?.(`agent_refused:${reason}`);
    return { turn: say([line]), refused: reason };
  };

  async function act(): Promise<Outcome> {
    switch (action.type) {
      case "show_jobs":
        return { turn: await run({ kind: "text", text: "jobs" }) };

      case "next_job": {
        const view = await scoped.loadView(userId);
        const open = view?.jobs ?? [];
        if (open.length === 0) return { turn: await run({ kind: "text", text: "jobs" }) };
        const ids = [...(deck?.jobIds ?? []), ...open.map((job) => job.id).filter((id) => !(deck?.jobIds ?? []).includes(id))];
        const others = open.filter((job) => job.id !== onScreenId);
        if (others.length === 0) return { turn: say([copy.lastOne()]) };
        const at = deck ? deck.at : -1;
        const pick = others.find((job) => ids.indexOf(job.id) > at) ?? others[0];
        const index = ids.indexOf(pick.id);
        return { turn: { replies: [cardOf(pick, index, ids.length)], state: { mode: "deck", deck: { jobIds: ids, at: index, shownAt: stamp }, updatedAt: stamp }, funnel: [] } };
      }

      case "apply": {
        if (ALL.test(fold(text))) return refuse("apply_all", copy.applyAll());
        const job = jobOf(action.jobId);
        if (!job) return refuse("unknown_job");
        // The card on screen, or a job the user named on its own in this message; anything else gets its card for their tap.
        const words = fold(text);
        const named = [...built.jobs.values()].filter((candidate) => {
          const company = fold(candidate.company);
          const role = fold(candidate.title);
          return (company.length > 1 && words.includes(company)) || (role.length > 3 && words.includes(role));
        });
        const namedAlone = named.length === 1 && named[0].id === job.id;
        if (job.id !== onScreenId && !namedAlone) {
          deps.warn?.("agent_refused:not_named");
          const view = await scoped.loadView(userId);
          const open = view?.jobs.find((candidate) => candidate.id === job.id);
          if (!open) return { turn: say([copy.notFound()]), refused: "not_named" };
          const ids = deck ? (deck.jobIds.includes(job.id) ? [...deck.jobIds] : [...deck.jobIds, job.id]) : [job.id];
          const index = ids.indexOf(job.id);
          return { turn: { replies: [{ text: copy.tapApply() }, cardOf(open, index, ids.length)], state: { mode: "deck", deck: { jobIds: ids, at: index, shownAt: stamp }, updatedAt: stamp }, funnel: [] }, refused: "not_named", jobId: job.id };
        }
        return { turn: await run({ kind: "button", payload: buttonId.apply(job.id) }), jobId: job.id };
      }

      case "skip":
      case "more": {
        const job = jobOf(action.jobId) ?? (action.jobId ? undefined : onScreenId ? { id: onScreenId } : undefined);
        if (!job) return refuse("unknown_job");
        return { turn: await run({ kind: "button", payload: action.type === "skip" ? buttonId.skip(job.id) : buttonId.more(job.id) }), jobId: job.id };
      }

      case "application": {
        if (action.applicationId && !built.applications.has(action.applicationId.trim().toUpperCase())) return refuse("unknown_application");
        return { turn: say([]), applicationId: action.applicationId ? built.applications.get(action.applicationId.trim().toUpperCase())?.id : undefined };
      }

      case "answer": {
        // The questions of a waiting application, asked here one by one (the same ask the "Answer here" tap opens).
        const asks = conversation.asks;
        if (!asks) return { turn: say([]) };
        const ref = action.applicationId?.trim().toUpperCase();
        if (ref && !built.applications.has(ref)) return refuse("unknown_application");
        const id = ref ? built.applications.get(ref)?.id : undefined;
        // A file-only one (a photo to upload) is named and passed over; the next one the chat can ask opens.
        const { info, notes } = await nextAskable(asks, userId, id ? await asks.load(userId, id) : null, []);
        if (!info) return { turn: { replies: [...notes, { text: notes.length > 0 ? copy.nothingElse() : copy.nothingWaiting() }], state: keep(), funnel: [] } };
        const opened = openAsk(info, input.state, now);
        return { turn: { replies: [...notes, opened.reply], state: opened.state ?? keep(), funnel: [] }, applicationId: info.applicationId };
      }

      case "filter": {
        const wanted = cleanFilter(action.filter);
        if (!wanted) return { turn: say([]) };
        const scope = narrowed(conversation, wanted);
        const view = await scope.loadView(userId);
        if (!view || view.jobs.length === 0) return { turn: say([copy.noneMatch()]), newFilter: filter };
        // A fresh deck of the matching jobs, from the first.
        return { turn: await converse({ ...input, state: null, message: { kind: "text", text: "jobs" } }, scope), newFilter: wanted };
      }

      case "set_morning": {
        const match = /^(\d{1,2})[:.](\d{2})$/.exec((action.time ?? "").trim());
        const time = match ? `${match[1].padStart(2, "0")}:${match[2]}` : "";
        if (!isMorningTime(time)) return refuse("bad_setting", copy.settingBad());
        const result = await deps.updateSettings(userId, { morningAt: time });
        return result === "ok" ? { turn: say([copy.morningSet(time)]) } : refuse("bad_setting", copy.settingBad());
      }

      case "set_drops": {
        const drops = action.drops;
        if (drops === undefined || !Number.isInteger(drops) || drops < 0 || drops > deps.maxDropsPerDay) return refuse("bad_setting", copy.settingBad());
        const result = await deps.updateSettings(userId, { dropsPerDay: drops });
        return result === "ok" ? { turn: say([copy.dropsSet(drops)]) } : refuse("bad_setting", copy.settingBad());
      }

      case "pause": {
        const days = action.days === undefined ? NaN : Math.round(action.days);
        if (!Number.isFinite(days) || days < 1 || days > MAX_PAUSE_DAYS) return refuse("bad_setting", copy.pauseHow());
        const until = new Date(now.getTime() + days * 24 * 3600_000);
        return { turn: { ...say([copy.paused(days, dayWords(until, input.timezone ?? "Asia/Kolkata"))]), link: { pausedUntil: until } } };
      }

      case "resume": {
        const paused = input.pausedUntil && input.pausedUntil.getTime() > now.getTime();
        if (!paused) return { turn: say([copy.notPaused(input.morningAt)]) };
        return { turn: { ...say([copy.started(input.morningAt)]), link: { pausedUntil: null } } };
      }

      case "status": {
        // The numbers are the code's, never the model's (5 Dec: "Status" got only "Sure, here's an update").
        const { counts, limits, applications } = built.facts;
        const waiting = applications.filter((row) => row.waitsFor !== null).map((row) => row.company);
        return { turn: say([copy.statusLine(counts.today, counts.yesterday, limits.inFlight, waiting, counts.needYou)]) };
      }

      default:
        // none, help: the reply is the whole answer; the card on screen stays where it was.
        return { turn: say([]) };
    }
  }

  const outcome = await act();
  const lead = outcome.refused || replaced || !reply ? [] : [{ text: reply }];
  let replies: Reply[] = [...lead, ...outcome.turn.replies];
  if (replies.length === 0) replies = [{ text: copy.unknown() }];
  trace({ path: "model", action: action.type, ...(outcome.refused ? { refused: outcome.refused } : {}), replaced, ...(offending ? { ungrounded: offending } : {}), ...(outcome.jobId ? { jobId: outcome.jobId } : {}), ...(outcome.applicationId ? { applicationId: outcome.applicationId } : {}) });

  const said = replies.map((entry) => entry.text).join("\n");
  const kept = remember(history, [{ role: "user", text }, { role: "agent", text: said }], now);
  const detail = outcome.refused ? `refused:${outcome.refused}` : replaced ? `${action.type}:replaced` : action.type;
  const newFilter = outcome.newFilter !== undefined ? outcome.newFilter : filter;
  return withLink(finish({ ...outcome.turn, replies, funnel: [...outcome.turn.funnel, note(detail)] }, kept, newFilter));
}
