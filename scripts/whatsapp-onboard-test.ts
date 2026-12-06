// Y14 (docs/whatsapp-onboarding/TASKS.md#y14): the onboarding conversation, offline. A memory store and a recording client
// stand in for Postgres and Meta; the flow runs through the same entry points the worker uses (handleInbound for a number
// nobody linked, handleLinkedMessage for a linked one, onboardEvent for the resume's outcome, remindIfDue for the nudge).
// Synthetic numbers only. npx tsx scripts/whatsapp-onboard-test.ts
import type { AgentDeps } from "../src/modules/whatsapp/agent";
import { handleLinkedMessage, type ChatDeps } from "../src/modules/whatsapp/chat";
import type { SendTarget } from "../src/modules/whatsapp/client";
import { copy, onboardCopy as say } from "../src/modules/whatsapp/copy";
import { createPhoneUser, phoneUserIsTest, type IdentityStore } from "../src/modules/whatsapp/identity";
import { handleInbound } from "../src/modules/whatsapp/inbound";
import { nextStep, onboardEvent, remindIfDue, type OnboardDeps, type OnboardFacts } from "../src/modules/whatsapp/onboard";
import { formatLpa, matchTrack, parseCtc, parseNoticeDays } from "../src/modules/whatsapp/onboard-parse";
import { readState, type ConversationState } from "../src/modules/whatsapp/state";
import type { LinkRow, Store } from "../src/modules/whatsapp/store";
import type { InboundMessage } from "../src/modules/whatsapp/webhook";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const TEST_PHONE = "+15550100001";
process.env.WHATSAPP_TEST_NUMBERS = TEST_PHONE;

type Sent = { to: string; userId: string | null; how: "text" | "buttons" | "list"; text: string; ids: string[]; titles: string[]; rows: string[] };

/** One world: links, profiles as facts, answers, and everything sent and logged. */
function world(start = new Date("2026-12-07T10:00:00+05:30")) {
  let clock = start;
  const links = new Map<string, LinkRow>();
  const facts = new Map<string, OnboardFacts>();
  const sent: Sent[] = [];
  const logs: string[] = [];
  const queued: Array<{ userId: string; mediaId: string }> = [];
  const created: string[] = [];
  const deleted: string[] = [];
  const counters = new Map<string, number>();
  let signupsMax = 200;
  let users = 0;
  const blank = (): OnboardFacts => ({ hasResume: false, email: "", tracks: [], suggestedTracks: [], country: null, firstName: "Asha", answers: {} });
  const store = {
    async findLinkByPhone(phone: string) {
      return [...links.values()].find((link) => link.phone === phone) ?? null;
    },
    async findLinkByUser(userId: string) {
      return links.get(userId) ?? null;
    },
    async saveState(userId: string, state: ConversationState) {
      const link = links.get(userId);
      if (link) link.state = state;
    },
    async updateConsent(userId: string, patch: Partial<LinkRow>) {
      const link = links.get(userId);
      if (link) Object.assign(link, patch);
    },
    async touchInbound(userId: string, now: Date) {
      const link = links.get(userId);
      if (link) link.lastInboundAt = now;
    },
  } as unknown as Store;
  const record = async (target: SendTarget, how: Sent["how"], text: string, buttons: Array<{ id: string; title: string }> = [], rows: Array<{ id: string; title: string }> = []) => {
    sent.push({ to: target.to, userId: target.userId, how, text, ids: [...buttons, ...rows].map((entry) => entry.id), titles: buttons.map((entry) => entry.title), rows: rows.map((entry) => entry.title) });
    return `wamid.${sent.length}`;
  };
  const client = {
    sendText: (target: SendTarget, text: string) => record(target, "text", text),
    sendButtons: (target: SendTarget, text: string, buttons: Array<{ id: string; title: string }>) => record(target, "buttons", text, buttons),
    sendList: (target: SendTarget, text: string, _label: string, rows: Array<{ id: string; title: string }>) => record(target, "list", text, [], rows),
    markRead: async () => undefined,
  };
  const deps: OnboardDeps = {
    store,
    client,
    facts: async (userId) => structuredClone(facts.get(userId) ?? blank()),
    async saveAnswer(userId, key, _question, answer) {
      const row = facts.get(userId) ?? blank();
      row.answers[key] = answer;
      facts.set(userId, row);
    },
    async saveEmail(userId, email) {
      (facts.get(userId) ?? blank()).email = email;
    },
    async saveTracks(userId, tracks) {
      (facts.get(userId) ?? blank()).tracks = tracks;
    },
    async readResume(userId, mediaId) {
      queued.push({ userId, mediaId });
    },
    async createUser(phone) {
      users += 1;
      const userId = `u${users}`;
      created.push(userId);
      links.set(userId, { userId, phone, linkedAt: clock, optedOutAt: null, pausedUntil: null, timezone: "Asia/Kolkata", morningAt: "08:30", dropsPerDay: 6, lastInboundAt: clock, lastOutboundAt: null, ignored: 0, state: null, plan: null });
      facts.set(userId, blank());
      return { ok: true, userId };
    },
    async resetTestUser(userId) {
      deleted.push(userId);
      links.delete(userId);
      return true;
    },
    async allow(key, max) {
      const limit = key === "wa-signups" ? signupsMax : max;
      const count = (counters.get(key) ?? 0) + 1;
      counters.set(key, count);
      return count <= limit;
    },
    rules: { signupsPerDay: 200, reminders: 1, quietHours: ["23:00", "08:00"] },
    track: async (step, userId, detail) => void logs.push(`track ${step} ${userId} ${detail}`),
    now: () => clock,
    warn: (what) => void logs.push(`warn ${what}`),
  };
  let modelCalls = 0;
  const agent = {
    model: async () => {
      modelCalls += 1;
      throw new Error("the model must not be called while onboarding");
    },
  } as unknown as AgentDeps;
  const chat = (onboard: OnboardDeps | undefined = deps): ChatDeps => ({
    store,
    client,
    conversation: {} as ChatDeps["conversation"],
    agent,
    onboard,
    track: async () => undefined,
    warn: (what) => void logs.push(`warn ${what}`),
  });
  let n = 0;
  const msg = (from: string, body: Partial<InboundMessage>): InboundMessage => ({ wamid: `in.${(n += 1)}`, from, kind: "text", timestamp: 0, ...body });
  /** Sends one message as the worker would: a stranger through handleInbound, a linked number through the chat. */
  async function say_(from: string, body: Partial<InboundMessage>) {
    const before = sent.length;
    const link = await store.findLinkByPhone(from);
    if (link) {
      await store.touchInbound(link.userId, clock);
      await handleLinkedMessage(links.get(link.userId)!, msg(from, body), chat());
    } else {
      await handleInbound(msg(from, body), { store, client, allow: deps.allow, onStranger: (m) => import("../src/modules/whatsapp/onboard").then((o) => o.startOrContinue(m, deps) as Promise<`onboard_${string}`>), now: () => clock });
    }
    return sent.slice(before);
  }
  return {
    links,
    facts,
    sent,
    logs,
    queued,
    created,
    deleted,
    deps,
    chat,
    say: say_,
    text: (from: string, text: string) => say_(from, { kind: "text", text }),
    tap: (from: string, payload: string, kind: "button" | "list" = "button") => say_(from, { kind, payload, text: payload }),
    doc: (from: string, over: Partial<InboundMessage> = {}) => say_(from, { kind: "document", mediaId: "123456789", mime: "application/pdf", size: 200_000, ...over }),
    advance: (ms: number) => void (clock = new Date(clock.getTime() + ms)),
    at: (date: Date) => void (clock = date),
    now: () => clock,
    setSignups: (max: number) => void (signupsMax = max),
    modelCalls: () => modelCalls,
    state: (userId: string) => readState(links.get(userId)?.state),
    event: (userId: string, internal: "resume_read" | "resume_failed", failure?: "read_failed" | "not_pdf") => onboardEvent(links.get(userId)!, internal === "resume_read" ? { internal, userId } : { internal, userId, failure: failure ?? "read_failed" }, deps),
  };
}

const texts = (messages: Sent[]) => messages.map((m) => m.text);

async function main() {
  // ---- The CTC parser (20 inputs).
  const table: Array<[string, number | null]> = [
    ["12 LPA", 12],
    ["12LPA", 12],
    ["12.5 lakh", 12.5],
    ["12.5 lakhs", 12.5],
    ["8 lacs", 8],
    ["12 L", 12],
    ["850000", 8.5],
    ["8,50,000", 8.5],
    ["₹8,50,000", 8.5],
    ["Rs. 1200000", 12],
    ["INR 12,00,000", 12],
    ["1.2 cr", 120],
    ["1 crore", 100],
    ["12", 12],
    ["85k per month", 10.2],
    ["50000 per month", 6],
    ["12 lpa fixed + 2 variable", 12],
    ["$120k", null],
    ["lots", null],
    ["5000", null],
  ];
  const wrong = table.filter(([input, want]) => parseCtc(input) !== want);
  check("the CTC parser reads its 20 inputs", wrong.length === 0, wrong.map(([input]) => `${input} -> ${parseCtc(input)}`).join("; "));
  check("CTC shown as LPA with one decimal", formatLpa(14.4) === "14.4 LPA" && formatLpa(12) === "12 LPA" && formatLpa(0) === "0" && formatLpa(12 * 1.3) === "15.6 LPA");
  check("notice days read from words", parseNoticeDays("immediately") === 0 && parseNoticeDays("45") === 45 && parseNoticeDays("2 months") === 60 && parseNoticeDays("3 weeks") === 21 && parseNoticeDays("soon") === null);
  check("a typed role finds its track", matchTrack("data engineering") === "data_engineering" && matchTrack("Backend") === "backend" && matchTrack("platform engineering") !== "data_engineering" && matchTrack("zzz") === null);

  // ---- A stranger: "hi" sends W1 and makes nothing; How it works; Get started makes the user and the link, then W3.
  const w = world();
  const phone = "+15550109999";
  const hi = await w.text(phone, "hi");
  check('"hi" from an unknown number sends W1 with Get started and How it works', hi.length === 1 && hi[0].text === say.welcome() && hi[0].ids.join() === "ob:start,ob:how");
  check('"hi" alone creates no user and no link', w.created.length === 0 && w.links.size === 0);
  const how = await w.tap(phone, "ob:how");
  check("How it works sends W2 with Get started", how[0]?.text === say.howItWorks && how[0].ids.join() === "ob:start");
  const started = await w.tap(phone, "ob:start");
  const userId = w.created[0];
  const link = userId ? w.links.get(userId) : undefined;
  check("Get started creates the user and the link, and sends W3", w.created.length === 1 && link?.phone === phone && started.length === 1 && started[0].text === say.resume);
  check("the state is onboard, asking for the resume", w.state(userId)?.mode === "onboard" && w.state(userId)?.onboard?.asking === "resume");
  check("Get started is recorded as whatsapp_onboard_start", w.logs.includes(`track whatsapp_onboard_start ${userId} chat`));

  // ---- The steps, in order.
  const word = await w.text(phone, "here it is");
  check("text instead of the resume restates it", word.length === 1 && word[0].text === say.resumeMiss);
  const docx = await w.doc(phone, { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
  check("a Word file gets W6a and nothing is queued", docx[0]?.text === say.notPdf && w.queued.length === 0);
  const big = await w.doc(phone, { size: 6_000_000 });
  check("a file over 5 MB gets W6b", big[0]?.text === say.tooBig && w.queued.length === 0);
  const pdf = await w.doc(phone);
  check("a PDF is queued, W4 then Q1 (the notice list) at once", w.queued.length === 1 && texts(pdf).join("|") === `${say.received}|${say.notice}` && pdf[1].how === "list");
  check("the resume is reading", w.state(userId)?.onboard?.resume === "reading");

  const notice = await w.tap(phone, "ob:notice:30", "list");
  check("Q1 saves notice_period 30 and asks Q2 with I'm a fresher", w.facts.get(userId)?.answers.notice_period === "30" && notice[0]?.text === say.currentCtc && notice[0].ids.join() === "ob:fresher");

  // A miss, then a second miss.
  const miss1 = await w.text(phone, "a good amount");
  check("a miss restates Q2 with what it expects", miss1.length === 1 && miss1[0].text === say.currentMiss && miss1[0].ids.join() === "ob:fresher");
  const miss2 = await w.text(phone, "not telling");
  check("a second miss gives W10 and the question again", texts(miss2).join("|") === `${say.help}|${say.currentCtc}`);

  const ctc = await w.text(phone, "12 LPA");
  check('Q2 saves "12 LPA" and Q3 offers +20% and +30% from it', w.facts.get(userId)?.answers.current_ctc === "12 LPA" && ctc[0]?.text === `${say.saved} ${say.expectedCtc}` && ctc[0].titles.join() === "+20% · 14.4 LPA,+30% · 15.6 LPA,Type it");
  const expected = await w.tap(phone, "ob:exp:20");
  check("Q3 saves 14.4 LPA; the email waits for the resume (W5)", w.facts.get(userId)?.answers.expected_ctc === "14.4 LPA" && expected.length === 1 && expected[0].text === say.stillReading && w.state(userId)?.onboard?.asking === null);

  // The resume is read. This one has no email, so the one-by-one steps (the fallback to "what we found") run.
  const row = w.facts.get(userId)!;
  Object.assign(row, { hasResume: true, email: "", suggestedTracks: ["backend", "fullstack"], country: "India" });
  const read = w.sent.length;
  await w.event(userId, "resume_read");
  const afterRead = w.sent.slice(read);
  check("resume_read with no email on the resume asks for it", afterRead.length === 1 && afterRead[0].text === say.emailType);
  const yes = await w.text(phone, "rahul.work@gmail.com");
  check("a typed email is kept; Q5 names the suggested tracks", w.facts.get(userId)?.email === "rahul.work@gmail.com" && yes[0]?.text === say.tracks(["Backend", "Full-stack"]) && yes[0].ids.join() === "ob:tracks:ok,ob:tracks:change");

  // Change the tracks: the list, a pick, another, That's all.
  const change = await w.tap(phone, "ob:tracks:change");
  const rows = change[0]?.rows ?? [];
  check("Change opens the list: suggested first, at most 9, then Other", change[0]?.how === "list" && rows[0] === "Backend" && rows.length === 10 && rows[9] === "Other (type it)");
  const pick = await w.tap(phone, "ob:track:data_engineering", "list");
  check("a pick says Added and offers That's all, Add another, Start over", pick[0]?.text === say.trackAdded("Data engineering") && pick[0].ids.join() === "ob:tracks:done,ob:tracks:more,ob:tracks:reset");
  await w.tap(phone, "ob:tracks:more");
  await w.tap(phone, "ob:track:other", "list");
  await w.text(phone, "backend");
  const done = await w.tap(phone, "ob:tracks:done");
  check("That's all saves the picked tracks and asks Q6", w.facts.get(userId)?.tracks.join() === "data_engineering,backend" && done[0]?.text === say.location && done[0].ids.join() === "ob:loc:india,ob:loc:india_us,ob:loc:anywhere");

  const loc = await w.tap(phone, "ob:loc:india_us");
  check("Q6 saves India,US as the web does; Q7 offers the home country", w.facts.get(userId)?.answers.preferred_location === "India,US" && loc[0]?.titles.join() === "India,Another country");
  const other = await w.tap(phone, "ob:cit:other");
  check("Another country asks which", other[0]?.text === say.citizenshipType);
  const cit = await w.text(phone, "canada, india");
  check("the countries are saved tidied; Q8 follows", w.facts.get(userId)?.answers.citizenship === "Canada, India" && cit[0]?.text === say.acknowledgements);

  // Stop in the middle: confirmed, and the next message continues.
  const stop = await w.text(phone, "stop");
  check("stop mid-onboarding asks to confirm", stop[0]?.text === copy.confirmStop() && w.state(userId)?.mode === "confirm_stop");
  const sure = await w.text(phone, "yes");
  check("yes stops: the link and the answers are kept", sure[0]?.text === copy.stopped() && w.links.get(userId)?.optedOutAt !== null && w.facts.get(userId)?.answers.citizenship === "Canada, India");
  const back = await w.text(phone, "hi");
  check("the next message opts back in and asks Q8 again", w.links.get(userId)?.optedOutAt === null && back[0]?.text === say.acknowledgements);

  const ack = await w.tap(phone, "ob:ack:yes");
  check("Q8 saves Yes; W8c ends it with the name; the state leaves onboarding", w.facts.get(userId)?.answers.accept_acknowledgements === "Yes" && ack.length === 1 && ack[0].text === say.finding("Asha") && w.state(userId)?.mode === "idle" && !w.state(userId)?.onboard);
  check("done is recorded with the seconds", w.logs.some((line) => line.startsWith(`track whatsapp_onboard_done ${userId} seconds:`)));
  check("the model was never called while onboarding", w.modelCalls() === 0);

  const every = w.sent.flatMap((m) => [...m.titles]);
  const rowsAll = w.sent.flatMap((m) => m.rows);
  check("every button title fits 20 characters and every row 24", every.every((title) => title.length <= 20) && rowsAll.every((title) => title.length <= 24), [...every.filter((t) => t.length > 20), ...rowsAll.filter((t) => t.length > 24)].join());
  check("no email, CTC or number appears in any log line", !w.logs.some((line) => /@|LPA|lakh|5550109999|rahul/i.test(line)));
  check("no message carries an emoji", !w.sent.some((m) => /\p{Extended_Pictographic}/u.test(m.text)));

  // ---- Every list and button the steps can send fits (Q1's rows and the full track list included).
  check("Q1's rows fit 24", say.noticeRows.every((r) => r.title.length <= 24) && say.locations.every((b) => b.title.length <= 20));

  // ---- A seeded web user: every answered step is skipped, and a 2-day gap resumes at the first missing step.
  const s = world();
  const seeded = "+15550102222";
  await s.tap(seeded, "ob:start");
  const sid = s.created[0];
  Object.assign(s.facts.get(sid)!, { hasResume: true, email: "asha@example.com", tracks: ["backend"], country: "India", answers: { notice_period: "30", current_ctc: "10 LPA", expected_ctc: "13 LPA", preferred_location: "India" } });
  const skip = await s.text(seeded, "hi");
  check("a user with every earlier answer starts at citizenship", skip.length === 1 && skip[0].text === say.citizenship);
  check("nextStep skips what exists", nextStep(s.facts.get(sid)!, { asking: null, startedAt: s.now().toISOString() }) === "citizenship");
  s.advance(2 * 24 * 3600_000);
  delete s.facts.get(sid)!.answers.preferred_location;
  const gap = await s.text(seeded, "what was I doing");
  check("after a 2-day gap the first missing step is asked, no miss counted", gap.length === 1 && gap[0].text === say.location && (s.state(sid)?.onboard?.misses ?? 0) === 0);

  // ---- A web user who signed in with a new number and stopped before the resume: "hi" starts at step 1 (G6).
  const g = world();
  const webPhone = "+15550103333";
  g.links.set("web1", { userId: "web1", phone: webPhone, linkedAt: g.now(), optedOutAt: null, pausedUntil: null, timezone: "Asia/Kolkata", morningAt: "08:30", dropsPerDay: 6, lastInboundAt: null, lastOutboundAt: null, ignored: 0, state: null, plan: null });
  g.facts.set("web1", { hasResume: false, email: "", tracks: [], suggestedTracks: [], country: null, firstName: null, answers: { notice_period: "0" } });
  const g6 = await g.text(webPhone, "Hi");
  check('a linked user with no resume writing "Hi" is asked for the resume', g6.length === 1 && g6[0].text === say.resume && g.state("web1")?.mode === "onboard");
  await g.doc(webPhone);
  const afterDoc = g.sent.slice(-2);
  check("an answered notice is skipped: after W4 comes Q2", texts(afterDoc).join("|") === `${say.received}|${say.currentCtc}`);

  // ---- resume_failed asks for the file again and keeps the answers.
  await g.text(webPhone, "fresher");
  check("I'm a fresher saves 0", g.facts.get("web1")?.answers.current_ctc === "0");
  const fail = g.sent.length;
  await g.event("web1", "resume_failed", "read_failed");
  check("resume_failed sends W6c and asks for the resume; the answers stay", g.sent[fail]?.text === say.unreadable && g.state("web1")?.onboard?.asking === "resume" && g.facts.get("web1")?.answers.current_ctc === "0");

  // ---- Signups over the rule: W12 and no user.
  const f = world();
  f.setSignups(0);
  const full = await f.tap("+15550104444", "ob:start");
  check("signups over the rule get W12 and no user", full[0]?.text === say.signupsFull && f.created.length === 0);

  // ---- Y18 (TDD 4.14.3), cut 6 Dec: the "what we found" message after a resume read in the chat, with the guessed location
  // and citizenship; Looks right saves all of it; Change something opens a list of the four.
  const foundWorld = async (phone: string, over: Partial<OnboardFacts>, fit?: () => Promise<number | null>) => {
    const y = world();
    const warms: string[] = [];
    y.deps.cards = { ready: async () => false, view: async () => null, warm: async (userId) => void warms.push(userId) };
    if (fit) y.deps.fitCount = fit;
    await y.tap(phone, "ob:start");
    const id = y.created[0];
    Object.assign(y.facts.get(id)!.answers, { notice_period: "30", current_ctc: "12 LPA", expected_ctc: "15 LPA" });
    await y.doc(phone);
    Object.assign(y.facts.get(id)!, { hasResume: true, email: "rahul.k@gmail.com", suggestedTracks: ["backend", "fullstack"], country: "India", role: "Software Engineer", years: 2, skills: ["Go", "Python", "Kafka", "AWS"], ...over });
    const at = y.sent.length;
    await y.event(id, "resume_read");
    return { y, id, warms, found: y.sent.slice(at) };
  };
  const base = { name: "Asha", role: "Software Engineer", years: 2, skills: ["Go", "Python", "Kafka"], email: "r•••@gmail.com", roles: ["Backend", "Full-stack"], location: "India" as string | null, citizenship: "India", count: null as number | null };
  {
    const { y, id, warms, found } = await foundWorld("+15550108881", {}, async () => 121);
    check("y18: one message: name, role, years, three skills, masked email, roles, location, citizenship, the count", found.length === 1 && found[0].text === say.found({ ...base, count: 121 }) && found[0].ids.join() === "ob:found:ok,ob:found:change" && found[0].titles.join() === "Looks right,Change something");
    check("y18: the message has no full email and no number", !found[0].text.includes("rahul.k@") && !/\d{8}/.test(found[0].text));
    const ok = await y.tap("+15550108881", "ob:found:ok");
    const a = y.facts.get(id)!;
    check("y18: Looks right saves the email, tracks, location and citizenship in one step, queues the warm, asks the consents", a.tracks.join() === "backend,fullstack" && y.state(id)?.onboard?.emailConfirmed === true && a.answers.preferred_location === "India" && a.answers.citizenship === "India" && warms.length === 1 && ok.length === 1 && ok[0].text === say.acknowledgements);
  }
  {
    const { y, id } = await foundWorld("+15550108882", {});
    const typed = await y.text("+15550108882", "yes");
    check("y18: a typed yes is Looks right", y.facts.get(id)?.tracks.join() === "backend,fullstack" && typed[0]?.text === say.acknowledgements);
  }
  {
    const { y } = await foundWorld("+15550108883", {});
    const change = await y.tap("+15550108883", "ob:found:change");
    check("y18: Change something lists roles, email, where to work, citizenship", change.length === 1 && change[0].how === "list" && change[0].ids.join() === "ob:fix:roles,ob:fix:email,ob:fix:location,ob:fix:citizenship");
  }
  {
    const { y, id, warms } = await foundWorld("+15550108884", {});
    await y.tap("+15550108884", "ob:found:change");
    const roles = await y.tap("+15550108884", "ob:fix:roles", "list");
    const a = y.facts.get(id)!;
    check("y18: Change roles keeps the rest and opens the track list, suggested first", y.state(id)?.onboard?.emailConfirmed === true && a.answers.preferred_location === "India" && a.answers.citizenship === "India" && roles.length === 1 && roles[0].how === "list" && roles[0].rows[0] === "Backend" && y.state(id)?.onboard?.sub === "pick" && warms.length === 0);
    const pick = await y.tap("+15550108884", "ob:track:data_engineering", "list");
    check("y18: a pick from there works as before", pick[0]?.text === say.trackAdded("Data engineering"));
  }
  {
    const { y, id } = await foundWorld("+15550108885", {});
    await y.tap("+15550108885", "ob:found:change");
    const email = await y.tap("+15550108885", "ob:fix:email", "list");
    check("y18: Change email keeps the rest and asks for the email", email[0]?.text === say.emailType && y.facts.get(id)?.tracks.join() === "backend,fullstack" && y.facts.get(id)?.answers.citizenship === "India");
    const typed = await y.text("+15550108885", "rahul.work@gmail.com");
    check("y18: the typed email is kept and the consents follow", y.facts.get(id)?.email === "rahul.work@gmail.com" && typed[0]?.text === say.acknowledgements);
  }
  {
    const { y, id } = await foundWorld("+15550108886", {});
    await y.tap("+15550108886", "ob:found:change");
    const loc = await y.tap("+15550108886", "ob:fix:location", "list");
    check("y18: Change where to work keeps the rest and asks the location", loc[0]?.text === say.location && y.facts.get(id)?.answers.citizenship === "India" && !y.facts.get(id)?.answers.preferred_location && y.state(id)?.onboard?.emailConfirmed === true);
  }
  {
    const { y, id } = await foundWorld("+15550108887", {});
    await y.tap("+15550108887", "ob:found:change");
    const cit = await y.tap("+15550108887", "ob:fix:citizenship", "list");
    check("y18: Change citizenship keeps the rest and asks it", cit[0]?.text === say.citizenship && y.facts.get(id)?.answers.preferred_location === "India" && !y.facts.get(id)?.answers.citizenship);
  }
  {
    const { y, id, found } = await foundWorld("+15550108888", { suggestedTracks: [] });
    check("y18: no tracks found: the message names none", found[0]?.text === say.found({ ...base, roles: [] }));
    const ok = await y.tap("+15550108888", "ob:found:ok");
    check("y18: no tracks found: Looks right saves the rest and opens the track list", y.state(id)?.onboard?.emailConfirmed === true && y.facts.get(id)?.answers.citizenship === "India" && ok[0]?.how === "list");
  }
  {
    const { found } = await foundWorld("+15550108889", { country: "Canada" });
    check("y18: another home country: citizenship guessed from it, no location guess", found[0]?.text === say.found({ ...base, location: null, citizenship: "Canada" }));
  }
  {
    const started = Date.now();
    const { found } = await foundWorld("+15550108890", {}, () => new Promise<number | null>(() => undefined));
    check("y18: a fit count not known in 2 s is left out", found.length === 1 && !found[0].text.includes("open jobs") && Date.now() - started < 4000);
  }
  {
    const { found } = await foundWorld("+15550108891", { email: "" });
    check("y18: no email on the resume: it is asked as before", found[0]?.text === say.emailType);
  }

  // ---- Both CTCs in one message (6 Dec cut): two numbers save both; one number is the current CTC, as before.
  const payWorld = async (phone: string) => {
    const y = world();
    await y.tap(phone, "ob:start");
    const id = y.created[0];
    Object.assign(y.facts.get(id)!.answers, { notice_period: "30" });
    Object.assign(y.facts.get(id)!, { hasResume: true, email: "a@b.co", tracks: ["backend"] });
    const asked = await y.text(phone, "hi");
    return { y, id, asked };
  };
  {
    const { asked } = await payWorld("+15550109001");
    check("pay: one question asks both CTCs, with I'm a fresher", asked[0]?.text === say.currentCtc && asked[0].ids.join() === "ob:fresher");
  }
  const pairs: Array<[string, string, string]> = [["12, 15", "12 LPA", "15 LPA"], ["12 lpa and 15 lpa", "12 LPA", "15 LPA"], ["8.5 to 11", "8.5 LPA", "11 LPA"], ["1200000 / 1500000", "12 LPA", "15 LPA"]];
  for (const [i, [typed, current, expected]] of pairs.entries()) {
    const phone = `+1555010910${i}`;
    const { y, id } = await payWorld(phone);
    const next = await y.text(phone, typed);
    const a = y.facts.get(id)!.answers;
    check(`pay: "${typed}" saves ${current} and ${expected}, the expected step skipped`, a.current_ctc === current && a.expected_ctc === expected && Boolean(next[0]?.text.startsWith(say.saved)) && !next.some((m) => m.text.includes(say.expectedCtc)));
  }
  {
    const { y, id } = await payWorld("+15550109201");
    const one = await y.text("+15550109201", "12 LPA");
    check("pay: one number is the current CTC and the expected step follows", y.facts.get(id)?.answers.current_ctc === "12 LPA" && !y.facts.get(id)?.answers.expected_ctc && one[0]?.text === `${say.saved} ${say.expectedCtc}`);
  }
  {
    const { y, id } = await payWorld("+15550109202");
    await y.text("+15550109202", "15, 0");
    check("pay: an expected CTC of 0 is not saved; the expected step asks", y.facts.get(id)?.answers.current_ctc === "15 LPA" && !y.facts.get(id)?.answers.expected_ctc);
  }

  // ---- Test numbers: isTest, and reset deletes only a phone-made test user.
  const identity: IdentityStore & { rows: Map<string, { createdVia: string; phone: string }> } = {
    rows: new Map(),
    async createUserWithLink(row) {
      const id = `id${this.rows.size + 1}`;
      this.rows.set(id, { createdVia: row.createdVia, phone: row.phone });
      return { userId: id };
    },
    async findIdentity(id) {
      return this.rows.get(id) ?? null;
    },
    async deleteUser(id) {
      this.rows.delete(id);
    },
  };
  const madeTest = await createPhoneUser({ phone: TEST_PHONE, name: "T", source: "chat" }, identity);
  const madeReal = await createPhoneUser({ phone: "+15550105555", name: "R", source: "chat" }, identity);
  check("a test number's phone-made user is a test user; another number's is not", madeTest.ok && madeReal.ok && (await phoneUserIsTest(madeTest.userId, identity)) && !(await phoneUserIsTest(madeReal.userId, identity)));
  const t = world();
  await t.tap(TEST_PHONE, "ob:start");
  const reset = await t.text(TEST_PHONE, "reset");
  check("reset from a test number deletes its user", reset[0]?.text === say.testReset && t.deleted.length === 1 && t.links.size === 0);
  // Y17 (6 Dec, the second live run): a test user who finished onboarding is in the chat, not onboarding; reset still works.
  const finished = world();
  await finished.tap(TEST_PHONE, "ob:start");
  const finishedId = finished.created[0];
  finished.facts.get(finishedId)!.hasResume = true;
  finished.links.get(finishedId)!.state = { mode: "idle", updatedAt: finished.now().toISOString() };
  const finishedReset = await finished.text(TEST_PHONE, "reset");
  check("reset from a test number after onboarding (idle, a resume) still deletes its user", finishedReset[0]?.text === say.testReset && finished.deleted.length === 1 && finished.modelCalls() === 0);
  const r = world();
  await r.tap("+15550106666", "ob:start");
  const notReset = await r.text("+15550106666", "reset");
  check("reset from any other number is ordinary text (a miss)", r.deleted.length === 0 && notReset[0]?.text === say.resumeMiss);

  // ---- The reminder: once, after 2 hours, inside the window, outside quiet hours.
  const m = world(new Date("2026-12-07T10:00:00+05:30"));
  await m.tap("+15550107777", "ob:start");
  const mid = m.created[0];
  const remind = async () => {
    const before = m.sent.length;
    const ok = await remindIfDue(m.links.get(mid)!, m.deps, m.now());
    return { ok, sent: m.sent.slice(before) };
  };
  m.advance(90 * 60_000);
  check("no reminder before 2 hours", (await remind()).ok === false);
  m.advance(40 * 60_000);
  const first = await remind();
  check("the reminder goes after 2 hours: W9 and the question", first.ok && texts(first.sent).join("|") === `${say.reminder}|${say.resume}`);
  check("and only once", (await remind()).ok === false);
  const q = world(new Date("2026-12-07T21:30:00+05:30"));
  await q.tap("+15550108888", "ob:start");
  q.advance(2 * 3600_000); // 23:30 IST, in the quiet hours
  check("no reminder in the quiet hours", (await remindIfDue(q.links.get(q.created[0])!, q.deps, q.now())) === false);
  q.advance(10 * 3600_000); // 09:30 the next day, 12 hours on: still inside the window
  check("the reminder goes once the quiet hours end, the window still open", (await remindIfDue(q.links.get(q.created[0])!, q.deps, q.now())) === true);
  const c = world(new Date("2026-12-07T10:00:00+05:30"));
  await c.tap("+15550101111", "ob:start");
  c.advance(25 * 3600_000);
  check("no reminder once the window has closed", (await remindIfDue(c.links.get(c.created[0])!, c.deps, c.now())) === false);

  // ---- Y15: the first cards. The feed starts building when the tracks are saved; the end sends the first card, or W8c
  // and the card on feed_ready; W8d when nothing fits.
  const job = (id: string) => ({ id, title: `Role ${id}`, company: `Co ${id}`, location: "Bengaluru", requiredYears: 2, tier: "good" as const, reason: "Your Go and Postgres work matches the role." });
  const run = async (ready: boolean, jobs: string[]) => {
    const k = world();
    const warmed: string[] = [];
    let isReady = ready;
    k.deps.cards = {
      ready: async () => isReady,
      view: async () => ({ jobs: jobs.map(job), total: jobs.length, released: jobs.length, more: false }),
      warm: async (userId) => void warmed.push(userId),
    };
    const p = "+15550100777";
    await k.tap(p, "ob:start");
    const id = k.created[0];
    Object.assign(k.facts.get(id)!, { hasResume: true, email: "asha@example.com", suggestedTracks: ["backend"], country: "India", answers: { notice_period: "30", current_ctc: "10 LPA", expected_ctc: "13 LPA" } });
    await k.text(p, "hi");
    await k.tap(p, "ob:tracks:ok");
    await k.tap(p, "ob:loc:india");
    await k.tap(p, "ob:cit:home");
    const end = await k.tap(p, "ob:ack:no");
    return { k, id, end, warmed, setReady: () => void (isReady = true) };
  };
  const now1 = await run(true, ["j1", "j2"]);
  check("saving the tracks starts the feed build (whatsapp-warm)", now1.warmed.length >= 1 && now1.warmed[0] === now1.id);
  check("feed ready at the end: W8a, the first card (Apply, Skip), then the one-time line", now1.end.length === 3 && now1.end[0].text === say.allSet("Asha") && now1.end[1].ids[0] === "apply:j1" && now1.end[1].ids[1] === "skip:j1" && now1.end[2].text === say.afterFirstCard);
  check("the chat is in the deck with today's jobs", now1.k.state(now1.id)?.mode === "deck" && now1.k.state(now1.id)?.deck?.jobIds.join() === "j1,j2");
  check("the first card is recorded as whatsapp_onboard_first_card", now1.k.logs.some((line) => line.startsWith(`track whatsapp_onboard_first_card ${now1.id} seconds:`)));
  const later = await run(false, ["j3"]);
  check("feed still building: W8c, waiting for it", later.end.length === 1 && later.end[0].text === say.finding("Asha") && Boolean(later.k.state(later.id)?.awaitingCards));
  later.setReady();
  const before = later.k.sent.length;
  await onboardEvent(later.k.links.get(later.id)!, { internal: "feed_ready", userId: later.id }, later.k.deps);
  const ready = later.k.sent.slice(before);
  check("feed_ready sends W8b and the card, then the one-time line", ready.length === 3 && ready[0].text === say.firstReady && ready[1].ids[0] === "apply:j3" && later.k.state(later.id)?.mode === "deck" && !later.k.state(later.id)?.awaitingCards);
  const again = later.k.sent.length;
  await onboardEvent(later.k.links.get(later.id)!, { internal: "feed_ready", userId: later.id }, later.k.deps);
  check("a second feed_ready sends nothing", later.k.sent.length === again);
  const none = await run(true, []);
  check("nothing fits: W8d and idle", none.end.length === 1 && none.end[0].text === say.nothingYet("Asha") && none.k.state(none.id)?.mode === "idle");

  // ---- WHATSAPP_ONBOARDING=0: the old stranger line (no onStranger), and a linked user's chat untouched (no onboard deps).
  const o = world();
  const outs: string[] = [];
  const old = await handleInbound({ wamid: "x1", from: "+15550100002", kind: "text", text: "hi", timestamp: 0 }, { store: (o.deps.store as unknown) as Store, client: { sendText: async (_t, text) => (outs.push(text), "w") }, allow: async () => true });
  check("without onboarding a stranger gets the old line", old === "stranger_replied" && outs[0] === copy.stranger());

  console.log(failed ? `FAIL whatsapp-onboard (${failed})` : "PASS whatsapp-onboard");
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
