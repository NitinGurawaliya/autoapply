// Phase Y, Y2 (docs/whatsapp/TASKS.md#y2): receive, send, link. Offline: no database, no network, no Meta credentials.
// The webhook signature, the parsing of recorded payloads, the duplicate wamid, the link code (claimed once, expired,
// another user's, a test profile), the stranger reply and the Graph client against a stubbed fetch.
// Y3 adds the card, the deck, the plan and the morning; Y4 the questions (ask mode), the outbox (questions, results,
// window_closed) and the digest's Yesterday line. Y5 adds the drops (a seeded week of plans and of 5-minute nudges), STOP,
// start and pause, the settings, unlink and forget; and, when DATABASE_URL is set, unlink and account delete on a test user
// the script creates and deletes (no other row is read or touched). Y6 adds the conversational agent with a stubbed model
// (refused ids, apply only through swipeRight, the fast path never calling the model, the reply check, the fallbacks, the
// daily cap, the history, settings, pause and the session filter); the real model is scripts/whatsapp-agent-eval.ts.
// npx tsx scripts/whatsapp-test.ts
process.env.WHATSAPP_ENABLED = "1";
process.env.WHATSAPP_APP_SECRET = "test-app-secret-not-real";
process.env.WHATSAPP_VERIFY_TOKEN = "test-verify-token-not-real";
process.env.WHATSAPP_NUMBER_E164 = "+15550001111";
process.env.WHATSAPP_TEST_NUMBERS = "+91 90000 00001, 919000000002";
process.env.WHATSAPP_ACCESS_TOKEN = "test-token-not-real";
process.env.WHATSAPP_PHONE_NUMBER_ID = "100200300";
process.env.APP_URL = "https://app.example.test";

import { createClient, classifyError, MediaError, WhatsAppSendError, type SendTarget } from "../src/modules/whatsapp/client";
import { documentProblem, readWhatsAppResume, resumeEventReply } from "../src/modules/whatsapp/resume";
import { consentStep, readConsentWord } from "../src/modules/whatsapp/consent";
import { whatsappRules } from "../src/modules/governance/rules";
import { copy, DROP_TEMPLATE, MORNING_TEMPLATE, NEEDS_YOU_TEMPLATE } from "../src/modules/whatsapp/copy";
import { explainOutcome } from "../src/lib/explain";
import { FUNNEL_STEPS, WHATSAPP_STEPS } from "../src/lib/funnel";
import { handleInbound } from "../src/modules/whatsapp/inbound";
import { claimLink, createLinkCode, makeCode, parseJoin, unlink } from "../src/modules/whatsapp/link";
import { askId, CODE_KEY, dropParams, jobCard, matchChoices, matchOption, parseAskId, parseButtonId, pendingFrom, plain, question, readCode, type AskQuestion, type CardJob } from "../src/modules/whatsapp/cards";
import { handleLinkedMessage } from "../src/modules/whatsapp/chat";
import { converse, DECK_IDLE_MS, openAsk, type ApplyOutcome, type AskDeps, type AskInfo, type ConversationDeps, type Turn, type View } from "../src/modules/whatsapp/conversation";
import { runNudge } from "../src/modules/whatsapp/nudge";
import { deliver, resultText, type ResultFacts } from "../src/modules/whatsapp/outbox";
import { changeSettings, drawPlan, dropCheck, dropLimit, due, inQuietHours, localDay, planFor, zonedInstant } from "../src/modules/whatsapp/schedule";
import { HISTORY_TURNS, liveHistory, maskDigits, maskPhone, normalizePhone, phoneKey, readPlan, readState, whatsappEnabled, type ConversationState, type DayPlan } from "../src/modules/whatsapp/state";
import { agentTimeoutMs, firstPerson, respond, type AgentDeps, type AgentTrace } from "../src/modules/whatsapp/agent";
import type { CodeRow, LinkRow, MessageRow, Store } from "../src/modules/whatsapp/store";
import { inboundTiming, parseEvents, processWebhook, sign, verifyChallenge, verifySignature, type InboundJob, type InboundMessage } from "../src/modules/whatsapp/webhook";

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = "") {
  total += 1;
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}

/** The Store in memory, with the same one-step rules the SQL has (a unique wamid, a code spent once). */
function memoryStore(clock: () => Date = () => new Date()) {
  const messages = new Map<string, MessageRow & { status?: string; error?: string | null; createdAt: Date }>();
  const codes = new Map<string, CodeRow>();
  const links = new Map<string, LinkRow>();
  const testUsers = new Set<string>();
  const users = new Set<string>();
  const store: Store = {
    async listActiveLinks() {
      return [...links.values()].filter((link) => link.optedOutAt === null);
    },
    async saveState(userId, state) {
      const link = links.get(userId);
      if (link) link.state = state;
    },
    async savePlan(userId, plan) {
      const link = links.get(userId);
      if (link) link.plan = plan;
    },
    async updateSettings(userId, patch) {
      const link = links.get(userId);
      if (link) Object.assign(link, patch);
    },
    async insertMessage(row) {
      if (messages.has(row.wamid)) return false;
      messages.set(row.wamid, { ...row, createdAt: clock() });
      return true;
    },
    async applyStatus(wamid, status, error) {
      const row = messages.get(wamid);
      if (row && row.direction === "out") Object.assign(row, { status, error });
    },
    async pruneStrangerMessages(now) {
      let removed = 0;
      for (const [id, row] of messages) {
        if (row.userId !== null || row.createdAt.getTime() >= now.getTime() - 24 * 3600_000) continue;
        messages.delete(id);
        removed += 1;
      }
      return removed;
    },
    async saveCode(row) {
      if (codes.has(row.code)) throw new Error("duplicate code");
      codes.set(row.code, { ...row, usedAt: null });
    },
    async findCode(code) {
      return codes.get(code) ?? null;
    },
    async consumeCode(code, now) {
      const row = codes.get(code);
      if (!row || row.usedAt || row.expiresAt.getTime() <= now.getTime()) return false;
      row.usedAt = now;
      return true;
    },
    async deleteStaleCodes(userId, now) {
      for (const [code, row] of codes) if ((row.userId === userId && !row.usedAt) || row.expiresAt.getTime() < now.getTime() - 3600_000) codes.delete(code);
    },
    async findLinkByPhone(phone) {
      return [...links.values()].find((link) => link.phone === phone) ?? null;
    },
    async findLinkByUser(userId) {
      return links.get(userId) ?? null;
    },
    async userIsTest(userId) {
      return users.has(userId) ? testUsers.has(userId) : null;
    },
    async upsertLink(userId, phone, now) {
      links.set(userId, { userId, phone, linkedAt: now, optedOutAt: null, pausedUntil: null, timezone: "Asia/Kolkata", morningAt: "08:30", dropsPerDay: 2, lastInboundAt: now, lastOutboundAt: null, ignored: 0, state: null, plan: null });
    },
    async deleteLink(userId) {
      links.delete(userId);
    },
    async touchInbound(userId, now) {
      const link = links.get(userId);
      if (link) Object.assign(link, { lastInboundAt: now, ignored: 0 });
    },
    async touchOutbound(userId, now) {
      const link = links.get(userId);
      if (link) link.lastOutboundAt = now;
    },
    async countOutboundSince(userId, since) {
      return [...messages.values()].filter((row) => row.userId === userId && row.direction === "out" && row.createdAt.getTime() >= since.getTime()).length;
    },
    async bumpIgnored(userId) {
      const link = links.get(userId);
      if (link) link.ignored += 1;
    },
    async updateConsent(userId, patch) {
      const link = links.get(userId);
      if (link) Object.assign(link, patch);
    },
    async forgetUser(userId) {
      for (const [id, row] of messages) if (row.userId === userId) messages.delete(id);
      for (const [code, row] of codes) if (row.userId === userId) codes.delete(code);
      links.delete(userId);
    },
    async recordFailedSend(row) {
      messages.set(`failed:${messages.size}`, { wamid: `failed:${messages.size}`, userId: row.userId, direction: "out", kind: row.kind, applicationId: row.applicationId, status: "failed", error: row.error, createdAt: new Date() });
    },
  };
  return { store, messages, codes, links, addUser: (id: string, isTest = false) => (users.add(id), isTest && testUsers.add(id)) };
}

/** A recorded text message as Meta sends it. */
const metaBody = (value: Record<string, unknown>) => ({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550001111", phone_number_id: "100200300" }, ...value } }] }] });
const textPayload = (id: string, from: string, body: string) => metaBody({ contacts: [{ profile: { name: "A" }, wa_id: from }], messages: [{ from, id, timestamp: "1764576000", type: "text", text: { body } }] });

// ---- Y5: drops, pace and consent (docs/whatsapp/TASKS.md#y5)


const IST = "Asia/Kolkata";
const y5Job = (id: string, over: Partial<CardJob> = {}): CardJob => ({ id, title: `Role ${id}`, company: `Co ${id}`, location: "Bengaluru", requiredYears: 2, tier: "good", reason: "You run Docker and Kubernetes at work; the role is mostly both.", ...over });
const y5Link = (userId: string, over: Partial<LinkRow> = {}): LinkRow => ({ userId, phone: `+9198000${String(userId.length * 1000 + userId.charCodeAt(0)).padStart(5, "0")}`, linkedAt: new Date("2026-11-20T00:00:00Z"), optedOutAt: null, pausedUntil: null, timezone: IST, morningAt: "08:30", dropsPerDay: 6, lastInboundAt: null, lastOutboundAt: null, ignored: 0, state: null, plan: null, ...over });
const hasBadSpace = (value: string) => /[\n\t]|\s{4,}/.test(value);

type Sent = { userId: string; at: Date; how: "template" | "buttons" | "text" | "list"; name?: string; params?: string[]; ids: string[]; text?: string };

/** A client that records what it sends at the simulated time, writing the outbound row and the outbound time as the real one does. */
function recordingClient(memory: ReturnType<typeof memoryStore>, clock: () => Date) {
  const sent: Sent[] = [];
  let n = 0;
  const record = async (target: SendTarget, entry: Omit<Sent, "userId" | "at">) => {
    n += 1;
    await memory.store.insertMessage({ wamid: `wamid.Y5.${n}`, userId: target.userId, direction: "out", kind: entry.name ? `template:${entry.name}` : entry.how });
    if (target.userId) await memory.store.touchOutbound(target.userId, clock());
    sent.push({ userId: target.userId ?? "", at: clock(), ...entry });
    return `wamid.Y5.${n}`;
  };
  const client = {
    sendTemplate: (target: SendTarget, name: string, params: string[], payloads: string[] = []) => record(target, { how: "template", name, params, ids: payloads }),
    sendButtons: (target: SendTarget, text: string, buttons: Array<{ id: string }>) => record(target, { how: "buttons", text, ids: buttons.map((button) => button.id) }),
    sendText: (target: SendTarget, text: string) => record(target, { how: "text", text, ids: [] }),
    sendList: (target: SendTarget, text: string) => record(target, { how: "list", text, ids: [] }),
    markRead: async () => undefined,
  };
  return { sent, client };
}

const isDrop = (entry: Sent) => (entry.how === "template" ? entry.name === DROP_TEMPLATE : entry.how === "buttons" && entry.ids[0]?.startsWith("apply:"));
const isMorning = (entry: Sent) => (entry.how === "template" ? entry.name === MORNING_TEMPLATE : entry.how === "buttons" && entry.ids[0] === "show_me");

/** The conversation's outside world, as stubs: one open job, Apply and Skip recorded. */
function stubConversation(now: () => Date, record: { applied: string[]; skipped: string[]; asked: string[] }): ConversationDeps {
  return {
    now,
    loadView: async () => ({ jobs: [y5Job("x2")], total: 3, released: 3, more: false }),
    releaseMore: async () => null,
    apply: async (_userId, jobId) => (record.applied.push(jobId), { ok: true, applicationId: `app_${jobId}` }),
    skip: async (_userId, jobId) => (record.skipped.push(jobId), "ok"),
    describeJob: async (id) => ({ id, title: `Role ${id}`, company: `Co ${id}` }),
    jobUrl: () => "https://app.example.test/feed",
    asks: {
      load: async () => (record.asked.push("load"), null),
      next: async () => null,
      save: async () => (record.asked.push("save"), "ok"),
      isSensitive: () => false,
    },
  };
}

/**
 * Y9: jobs arriving at :47 every hour of the simulated clock (as ingest lands), `j<hour>`; the nudge's two loaders over
 * them. `reads` counts the feed reads (loadFresh calls); `swiped` holds a user's taps.
 */
function hourlyJobs(clock: () => Date, options: { from?: Date; until?: Date; none?: string[] } = {}) {
  const from = (options.from ?? new Date("2026-12-01T00:00:00Z")).getTime();
  const HOUR = 3600_000;
  const OFFSET = 47 * 60_000;
  const arrivals = () => {
    const now = clock().getTime();
    const until = Math.min(now, options.until?.getTime() ?? Infinity);
    const out: Array<{ id: string; at: number }> = [];
    for (let hour = Math.floor(from / HOUR); hour * HOUR + OFFSET <= until; hour += 1) if (hour * HOUR + OFFSET >= from) out.push({ id: `j${hour}`, at: hour * HOUR + OFFSET });
    return out;
  };
  const reads: string[] = [];
  const swiped = new Map<string, Set<string>>();
  return {
    reads,
    swiped,
    newestJobAt: async () => {
      const list = arrivals();
      return list.length ? new Date(list[list.length - 1].at) : null;
    },
    loadFresh: async (userId: string, since: Date) => {
      reads.push(userId);
      if (options.none?.includes(userId)) return [];
      // Newest first: the newest arrival is the best fit here, so a held job is overtaken by a newer one.
      return arrivals()
        .filter((job) => job.at > since.getTime() && !swiped.get(userId)?.has(job.id))
        .reverse()
        .map((job) => y5Job(job.id));
    },
  };
}

async function y5Checks() {
  const pace = whatsappRules();
  const GAP = pace.minGapMinutes * 60_000;
  check(
    "rules: the whatsapp_* rules come from config/rules.json through modules/governance (Y9: 6 drops, 2 paid templates, 30 messages, 23:00-08:00, 30 minutes, 3 ignored)",
    pace.dropsPerDay === 6 && pace.templateDropsPerDay === 2 && pace.messagesPerDay === 30 && pace.quietHours.join() === "23:00,08:00" && pace.minGapMinutes === 30 && pace.ignoredBeforeBackoff === 3,
  );

  // quiet hours, in the user's zone
  check(
    "quiet: 23:00 to 07:59 local is quiet, 08:00 to 22:59 is not, in the user's own zone",
    inQuietHours(new Date("2026-12-03T17:30:00Z"), IST, pace.quietHours) &&
      inQuietHours(new Date("2026-12-03T02:29:00Z"), IST, pace.quietHours) &&
      !inQuietHours(new Date("2026-12-03T02:30:00Z"), IST, pace.quietHours) &&
      !inQuietHours(new Date("2026-12-03T17:29:00Z"), IST, pace.quietHours) &&
      inQuietHours(new Date("2026-12-03T23:30:00Z"), "Europe/London", pace.quietHours) &&
      !inQuietHours(new Date("2026-12-03T12:00:00Z"), "Europe/London", pace.quietHours),
  );

  // the plan: the morning, and what carries over from day to day (Y9)
  {
    const link = { optedOutAt: null, pausedUntil: null, timezone: IST, morningAt: "08:30", dropsPerDay: 6 };
    const first = drawPlan(link, zonedInstant("2026-12-07", "00:05", IST))!;
    const yesterday: DayPlan = { ...first, sentDrops: 6, sentTemplates: 2, sentMorning: true, sentJobs: ["a", "b"], scannedAt: "2026-12-07T17:47:00.000Z" };
    const next = planFor({ ...link, plan: yesterday }, zonedInstant("2026-12-08", "00:05", IST));
    check(
      "plans: a new day starts at 0 drops and 0 templates and keeps the jobs already dropped and the last scan",
      next.changed && next.plan?.day === "2026-12-08" && next.plan.sentDrops === 0 && next.plan.sentTemplates === 0 && !next.plan.sentMorning && next.plan.sentJobs?.join() === "a,b" && next.plan.scannedAt === yesterday.scannedAt,
    );
    check("plans: a plan stored before Y9 (random drop times) still reads", readPlan({ day: "2026-12-07", morning: first.morning, drops: ["2026-12-07T09:00:00.000Z"], nextDrop: 0, sentMorning: false, sentDrops: 0 })?.sentDrops === 0);
    check("plans: a stopped or a paused user has no plan", drawPlan({ ...link, optedOutAt: new Date("2026-12-01T00:00:00Z") }, new Date(first.morning)) === null && drawPlan({ ...link, pausedUntil: new Date("2026-12-09T00:00:00Z") }, new Date(first.morning)) === null);
  }

  // a week of 5-minute nudges for seven users, a new job every hour
  {
    let clock = zonedInstant("2026-12-07", "00:00", IST);
    const memory = memoryStore(() => clock);
    const { sent, client } = recordingClient(memory, () => clock);
    memory.links.set("ana", y5Link("ana")); // never writes until day 4: paid templates (2 a day), then the back-off after 3 drops
    memory.links.set("raj", y5Link("raj", { lastInboundAt: zonedInstant("2026-12-06", "09:00", IST) })); // taps every drop 10 minutes after it lands: the window stays open, drops are plain cards
    memory.links.set("uma", y5Link("uma", { dropsPerDay: 1 })); // her own setting, 1 a day; writes every morning
    memory.links.set("kai", y5Link("kai")); // a question open all week
    memory.links.set("pia", y5Link("pia", { pausedUntil: new Date("2026-12-20T00:00:00Z") }));
    memory.links.set("sam", y5Link("sam", { optedOutAt: new Date("2026-12-01T00:00:00Z") }));
    memory.links.set("zed", y5Link("zed")); // nothing fits them
    const tracked: string[] = [];
    const jobs = ["a", "b", "c", "d", "e"].map((id) => y5Job(id));
    const feed = hourlyJobs(() => clock, { none: ["zed"] });
    const deps = {
      store: memory.store,
      client,
      loadView: async (userId: string): Promise<View> => ({ jobs: userId === "zed" ? [] : jobs, total: 5, released: 5, more: false }),
      track: async (step: string, context: { userId: string; jobId: string; detail: string }) => void tracked.push(`${step}:${context.userId}:${context.jobId}:${context.detail}`),
      pace,
      newestJobAt: feed.newestJobAt,
      loadFresh: feed.loadFresh,
      now: () => clock,
      warn: () => undefined,
    };
    const clockOf = (at: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: IST, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
    const reset = zonedInstant("2026-12-10", "09:00", IST);
    const end = zonedInstant("2026-12-14", "00:00", IST).getTime();
    for (; clock.getTime() < end; clock = new Date(clock.getTime() + 5 * 60_000)) {
      const time = clockOf(clock);
      if (time === "09:00") {
        await memory.store.touchInbound("raj", clock);
        await memory.store.touchInbound("uma", clock);
      }
      if (clock.getTime() === reset.getTime()) await memory.store.touchInbound("ana", clock);
      const raj = memory.links.get("raj")!;
      if (raj.lastOutboundAt && (!raj.lastInboundAt || raj.lastInboundAt < raj.lastOutboundAt) && clock.getTime() - raj.lastOutboundAt.getTime() >= 10 * 60_000) await memory.store.touchInbound("raj", clock);
      if (time === "00:00") memory.links.get("kai")!.state = { mode: "ask", ask: { applicationId: "app_k", kind: "answers", index: 0, keys: ["q"] }, updatedAt: clock.toISOString() };
      await runNudge(deps);
    }

    const problems: string[] = [];
    for (const userId of new Set(sent.map((entry) => entry.userId))) {
      const mine = sent.filter((entry) => entry.userId === userId).sort((a, b) => a.at.getTime() - b.at.getTime());
      mine.forEach((entry, index) => {
        if (isDrop(entry) && inQuietHours(entry.at, IST, pace.quietHours)) problems.push(`${userId} drop in quiet hours`);
        if (isDrop(entry) && index > 0 && entry.at.getTime() - mine[index - 1].at.getTime() < GAP) problems.push(`${userId} drop under the gap`);
      });
      const days = new Map<string, Sent[]>();
      for (const entry of mine) days.set(localDay(entry.at, IST), [...(days.get(localDay(entry.at, IST)) ?? []), entry]);
      for (const [day, list] of days) {
        if (list.filter(isDrop).length > pace.dropsPerDay) problems.push(`${userId} above 6 drops on ${day}`);
        if (list.filter((entry) => isDrop(entry) && entry.how === "template").length > pace.templateDropsPerDay) problems.push(`${userId} above 2 paid drops on ${day}`);
        if (list.length > pace.messagesPerDay) problems.push(`${userId} above the cap on ${day}`);
      }
      const ids = mine.filter(isDrop).map((entry) => entry.ids[0]);
      if (new Set(ids).size !== ids.length) problems.push(`${userId} got a job twice`);
    }
    const drops = (userId: string) => sent.filter((entry) => entry.userId === userId && isDrop(entry));
    const mornings = (userId: string) => sent.filter((entry) => entry.userId === userId && isMorning(entry));
    check(
      `week: 7 days of 5-minute nudges for 7 users, a new job every hour (${sent.length} messages): no drop in quiet hours, none under 30 minutes after the last message, never above 6 drops, 2 paid drops or 30 messages a day, no job twice`,
      problems.length === 0 && sent.length > 0,
      problems.slice(0, 3).join("; "),
    );
    check("week: the morning digest every day to each user with jobs who has not stopped or paused", ["ana", "raj", "uma", "kai"].every((userId) => mornings(userId).length === 7));
    const anaDrops = drops("ana");
    const before = anaDrops.filter((entry) => entry.at.getTime() < reset.getTime());
    const after = anaDrops.filter((entry) => entry.at.getTime() >= reset.getTime());
    check("back-off: after 3 drops with no reply no drop is sent, only the morning", before.length === 3 && mornings("ana").filter((entry) => entry.at.getTime() < reset.getTime()).length === 4, `${before.length} drops before the reply`);
    check("back-off: one reply resets it and the drops come back (3 more, then quiet again)", after.length === 3 && (memory.links.get("ana")?.ignored ?? 0) >= 3, `${after.length} after`);
    check("drop: with the window closed it is the paid template, at most 2 a day (ana's first day)", before.filter((entry) => localDay(entry.at, IST) === "2026-12-07").length === 2 && before.every((entry) => entry.how === "template"));
    const firstTemplate = before[0];
    const firstId = firstTemplate?.ids[0]?.slice("apply:".length) ?? "";
    check(
      "drop: the template is swipeapply_drop, company, role and the fit, with the job id in both buttons' payloads",
      firstTemplate?.name === "swipeapply_drop" && firstTemplate.params?.join("|") === `Co ${firstId}|Role ${firstId}|Good fit: You run Docker and Kubernetes at work; the role is mostly both.` && firstTemplate.ids.join() === `apply:${firstId},skip:${firstId}` && before.every((entry) => entry.params!.every((param) => param.length > 0 && !hasBadSpace(param))),
    );
    const rajDrops = drops("raj");
    const rajDays = new Map<string, number>();
    for (const entry of rajDrops) rajDays.set(localDay(entry.at, IST), (rajDays.get(localDay(entry.at, IST)) ?? 0) + 1);
    check("drop: with the window open it is the plain card, its three buttons carrying the job id; 6 a day all week", rajDrops.length === 42 && [...rajDays.values()].every((count) => count === 6) && rajDrops.every((entry) => entry.how === "buttons" && entry.ids.length === 3 && entry.ids[0].startsWith("apply:j")), `${rajDrops.length} drops`);
    const fresh = rajDrops.every((entry) => {
      const hour = Number(entry.ids[0].slice("apply:j".length));
      const arrived = hour * 3600_000 + 47 * 60_000;
      return arrived <= entry.at.getTime() && entry.at.getTime() - arrived < 24 * 3600_000;
    });
    check("drop: every job dropped arrived before it and less than a day before", fresh);
    const firstOfDay = rajDrops.filter((entry) => localDay(entry.at, IST) === "2026-12-08")[0];
    check("drop: the night's jobs are held, not sent: the day's first drop comes at 08:00, the end of the quiet hours", firstOfDay ? clockOf(firstOfDay.at) === "08:00" : false, firstOfDay ? clockOf(firstOfDay.at) : "none");
    check("drop: after a reply the window is open, so ana's first drops after it are plain cards", after[0]?.how === "buttons");
    const umaDays = new Set(drops("uma").map((entry) => localDay(entry.at, IST)));
    check("drop: a user who chose 1 a day gets 1 a day", drops("uma").length === 7 && umaDays.size === 7);
    check("ask mode: a user with a question open gets the morning, never a drop", drops("kai").length === 0 && mornings("kai").length === 7);
    check("pause and stop: a paused and a stopped user get nothing all week", sent.every((entry) => entry.userId !== "pia" && entry.userId !== "sam"));
    check("drop: none when nothing fits (and no morning either)", sent.every((entry) => entry.userId !== "zed"));
    check("drop: recorded for the funnel as whatsapp_drop with the job and how it went", tracked.includes(`whatsapp_drop:ana:${firstId}:template`) && tracked.some((line) => line.startsWith("whatsapp_drop:raj:j") && line.endsWith(":free")));
    const lastRaj = rajDrops.at(-1)?.ids[0].slice("apply:".length);
    check("drop: a plain card puts the deck on that job, so a typed apply means it", readState(memory.links.get("raj")?.state)?.mode === "deck" && readState(memory.links.get("raj")?.state)?.deck?.jobIds.join() === lastRaj);
  }

  // the moment a job comes in; no new job, no feed read; the caps and the gap
  {
    const room = (over: Partial<LinkRow> = {}) => y5Link("raj", { dropsPerDay: 6, lastInboundAt: zonedInstant("2026-12-03", "09:00", IST), lastOutboundAt: zonedInstant("2026-12-03", "10:00", IST), ...over });
    const setup = (link: LinkRow, start: Date, until?: Date, from = zonedInstant("2026-12-03", "14:00", IST)) => {
      let clock = start;
      const memory = memoryStore(() => clock);
      const { sent, client } = recordingClient(memory, () => clock);
      memory.links.set(link.userId, { ...link, plan: { day: "2026-12-03", morning: "2026-12-03T03:00:00.000Z", sentMorning: true, sentDrops: 0, ...(readPlan(link.plan) ?? {}) } });
      const feed = hourlyJobs(() => clock, { from, until });
      const deps = { store: memory.store, client, loadView: async () => null, track: async () => undefined, pace, newestJobAt: feed.newestJobAt, loadFresh: feed.loadFresh, now: () => clock, warn: () => undefined };
      return {
        memory,
        sent,
        feed,
        tick: async (at: Date) => {
          clock = at;
          return runNudge(deps);
        },
      };
    };
    const arrival = new Date("2026-12-03T09:47:00Z"); // 15:17 in Kolkata
    const moment = setup(room(), zonedInstant("2026-12-03", "15:15", IST), arrival, new Date("2026-12-03T09:00:00Z"));
    await moment.tick(zonedInstant("2026-12-03", "15:15", IST));
    const beforeIt = moment.sent.length;
    await moment.tick(zonedInstant("2026-12-03", "15:20", IST));
    check("moment: a job that arrives at 15:17 is on the user's phone at the 15:20 tick, as the card with Apply", beforeIt === 0 && moment.sent.length === 1 && isDrop(moment.sent[0]) && moment.sent[0].ids[0] === `apply:j${Math.floor(arrival.getTime() / 3600_000)}`);
    const readsBefore = moment.feed.reads.length;
    for (let minute = 25; minute <= 70; minute += 5) await moment.tick(new Date(zonedInstant("2026-12-03", "15:00", IST).getTime() + minute * 60_000));
    check("quiet tick: with no new job since the last scan, no feed is read and nothing is sent", moment.feed.reads.length === readsBefore + 1 && moment.sent.length === 1, `${moment.feed.reads.length - readsBefore} reads`);
    check("quiet tick: the scan that found nothing left marks the newest job seen", readPlan(moment.memory.links.get("raj")?.plan)?.scannedAt === arrival.toISOString());

    const capped = async (rows: number) => {
      const s = setup(room({ lastOutboundAt: null }), zonedInstant("2026-12-03", "15:00", IST));
      for (let index = 0; index < rows; index += 1) await s.memory.store.insertMessage({ wamid: `today.${index}`, userId: "raj", direction: "out", kind: "text" });
      const result = await s.tick(zonedInstant("2026-12-03", "15:00", IST));
      return { sent: s.sent, result, plan: readPlan(s.memory.links.get("raj")?.plan) };
    };
    const full = await capped(30);
    const space = await capped(29);
    check("cap: with 30 messages out today no drop goes and the job is held (not marked sent); with 29 it goes", full.sent.length === 0 && full.result.held === 1 && (full.plan?.sentJobs ?? []).length === 0 && space.sent.filter(isDrop).length === 1 && space.plan?.sentDrops === 1 && space.plan?.sentJobs?.length === 1);

    const paid = setup(room({ lastInboundAt: null, lastOutboundAt: null, plan: { day: "2026-12-03", morning: "2026-12-03T03:00:00.000Z", sentMorning: true, sentDrops: 2, sentTemplates: 2 } }), zonedInstant("2026-12-03", "15:00", IST));
    await paid.tick(zonedInstant("2026-12-03", "15:00", IST));
    check("paid cap: with the window closed and 2 paid drops sent today, the job waits (no read, no send)", paid.sent.length === 0 && paid.feed.reads.length === 0);
    await paid.memory.store.touchInbound("raj", zonedInstant("2026-12-03", "15:02", IST));
    await paid.tick(zonedInstant("2026-12-03", "15:05", IST));
    check("paid cap: the user writes, the window opens, and the held job goes as the free card", paid.sent.length === 1 && paid.sent[0].how === "buttons");

    const link = room({ lastOutboundAt: zonedInstant("2026-12-03", "11:50", IST) });
    const plan: DayPlan = { day: "2026-12-03", morning: "2026-12-03T03:00:00.000Z", sentMorning: true, sentDrops: 0 };
    const waits = dropCheck({ plan, link, now: zonedInstant("2026-12-03", "12:00", IST), pace, outboundToday: 3 });
    const goes = dropCheck({ plan, link, now: zonedInstant("2026-12-03", "12:20", IST), pace, outboundToday: 3 });
    const quiet = dropCheck({ plan, link, now: zonedInstant("2026-12-03", "23:05", IST), pace, outboundToday: 3 });
    check("gap: a drop 10 minutes after the last message waits and goes once 30 minutes have passed; at 23:05 it waits for the morning", !waits.send && waits.reason === "gap" && goes.send && !quiet.send && quiet.reason === "quiet_hours");
    const limit = dropCheck({ plan: { ...plan, sentDrops: 1 }, link: { ...link, dropsPerDay: 1, lastOutboundAt: null }, now: zonedInstant("2026-12-03", "14:00", IST), pace, outboundToday: 3 });
    check("limit: a user who lowered the drops a day gets no more that day", !limit.send && limit.reason === "drop_limit");
    check("limit: dropLimit is the user's setting, never above the rule", dropLimit({ dropsPerDay: 9 }, pace) === 6 && dropLimit({ dropsPerDay: 1 }, pace) === 1 && dropLimit({ dropsPerDay: 0 }, pace) === 0);

    const broken = setup(room({ lastOutboundAt: null }), zonedInstant("2026-12-03", "15:00", IST));
    let refuse = true;
    let at = zonedInstant("2026-12-03", "15:00", IST);
    const real = recordingClient(broken.memory, () => at);
    const failing = { ...real.client, sendButtons: async (...args: Parameters<typeof real.client.sendButtons>) => (refuse ? Promise.reject(new WhatsAppSendError("other", "131037")) : real.client.sendButtons(...args)) };
    const feed = hourlyJobs(() => at, { from: zonedInstant("2026-12-03", "14:00", IST) });
    const nudgeAt = (when: Date) => ((at = when), runNudge({ store: broken.memory.store, client: failing, loadView: async () => null, track: async () => undefined, pace, newestJobAt: feed.newestJobAt, loadFresh: feed.loadFresh, now: () => when, warn: () => undefined }));
    const failed = await nudgeAt(at);
    const failedPlan = readPlan(broken.memory.links.get("raj")?.plan);
    const failedRow = [...broken.memory.messages.values()].find((row) => row.status === "failed");
    check(
      "failure: a drop Meta refuses (131037) is a failed outbound row with the code, not counted against the day, and the job stays unsent",
      failed.failed === 1 && failed.drops === 0 && failedPlan?.sentDrops === 0 && (failedPlan?.sentJobs ?? []).length === 0 && failedRow?.kind === "drop" && failedRow.error === "other:131037",
    );
    refuse = false;
    const soon = await nudgeAt(zonedInstant("2026-12-03", "15:30", IST));
    const later = await nudgeAt(zonedInstant("2026-12-03", "16:05", IST));
    check("failure: drops to that user wait an hour, then the same job goes", soon.held === 1 && soon.drops === 0 && later.drops === 1 && real.sent.filter(isDrop).length === 1 && readPlan(broken.memory.links.get("raj")?.plan)?.dropFailedAt === undefined);
  }

  // the drop template's words and the Graph body
  {
    check("template: the drop template is swipeapply_drop", DROP_TEMPLATE === "swipeapply_drop");
    const messy = dropParams(y5Job("m", { company: "Acme\t*Labs*", title: "Platform\nEngineer", reason: "You  run\n\nDocker     and K8s.", tier: "strong" }));
    check("template: {{3}} is the fit in words and one line why; no variable has a line break, a tab or 4 spaces", messy.join("|") === "Acme Labs|Platform Engineer|Strong fit: You run Docker and K8s." && messy.every((param) => !hasBadSpace(param)));
    const bare = dropParams(y5Job("b", { tier: null, reason: "" }));
    const tierOnly = dropParams(y5Job("t", { tier: "stretch", reason: "" }));
    check("template: no variable is ever empty (no tier and no why still says it fits)", bare[2] === "It fits your profile." && tierOnly[2] === "Stretch." && bare.every((param) => param.length > 0));
    const memory = memoryStore();
    const bodies: Array<Record<string, unknown>> = [];
    const stub = (async (_url: string | URL | Request, init?: RequestInit) => (bodies.push(JSON.parse(String(init?.body))), new Response(JSON.stringify({ messages: [{ id: `wamid.D${bodies.length}` }] }), { status: 200 }))) as typeof fetch;
    const graph = createClient({ store: memory.store, fetchImpl: stub });
    const card = jobCard(y5Job("j9"));
    await graph.sendTemplate({ to: "+919876543210", userId: "ana" }, DROP_TEMPLATE, [...dropParams(y5Job("j9"))], [card.buttons[0].id, card.buttons[1].id]);
    const template = bodies[0].template as { name: string; components: Array<{ type: string; sub_type?: string; index?: string; parameters: Array<{ type: string; text?: string; payload?: string }> }> };
    check(
      "template: the Graph body names swipeapply_drop with three body variables and the job id in quick replies 0 (Apply) and 1 (Skip)",
      template.name === "swipeapply_drop" && template.components[0].parameters.length === 3 && template.components[1].sub_type === "quick_reply" && template.components[1].index === "0" && template.components[1].parameters[0].payload === "apply:j9" && template.components[2].index === "1" && template.components[2].parameters[0].payload === "skip:j9" && memory.messages.get("wamid.D1")?.kind === "template:swipeapply_drop",
    );
  }

  // a tap on a drop's button, hours later, goes through the same Apply and Skip
  {
    const record = { applied: [] as string[], skipped: [] as string[], asked: [] as string[] };
    const deps = stubConversation(() => new Date("2026-12-04T10:00:00Z"), record);
    const tapApply = await converse({ userId: "ana", morningAt: "08:30", state: null, message: { kind: "button", payload: "apply:x1", text: "Apply" } }, deps);
    await converse({ userId: "ana", morningAt: "08:30", state: null, message: { kind: "button", payload: "skip:x1", text: "Skip" } }, deps);
    check("drop tap: Apply on a drop hours later applies to that job (the swipeRight path), Skip skips it, and the next card follows", record.applied.join() === "x1" && record.skipped.join() === "x1" && tapApply.replies[0].text === copy.applying("Co x1") && tapApply.replies[1]?.buttons?.[0].id === "apply:x2");
  }

  // STOP, yes, start, pause: code, never a model (consent.ts)
  {
    const now = new Date("2026-12-03T13:00:00Z");
    const record = { applied: [] as string[], skipped: [] as string[], asked: [] as string[] };
    const deps = stubConversation(() => now, record);
    const talk = (state: ConversationState | null, message: { kind: string; text?: string; payload?: string }, over: { optedOutAt?: Date | null; pausedUntil?: Date | null } = {}) => converse({ userId: "ana", morningAt: "08:30", state, message, timezone: IST, ...over }, deps);
    const deck: ConversationState = { mode: "deck", deck: { jobIds: ["x1", "x2"], at: 1, shownAt: now.toISOString() }, updatedAt: now.toISOString() };

    const stop = await talk(deck, { kind: "text", text: "STOP" });
    check("stop: STOP asks first, with Yes, stop and No, keep them, and keeps the deck beside it", stop.replies.length === 1 && stop.replies[0].text === copy.confirmStop() && stop.replies[0].buttons?.map((button) => button.id).join() === "stop_yes,stop_no" && stop.state.mode === "confirm_stop" && stop.state.before === "deck" && stop.state.deck?.at === 1 && !stop.link);
    const yes = await talk(stop.state, { kind: "button", payload: "stop_yes", text: "Yes, stop" });
    const typedYes = await talk(stop.state, { kind: "text", text: "yes" });
    check("stop: yes (tapped or typed) sets optedOutAt and says Stopped; the chat is idle", yes.link?.optedOutAt?.getTime() === now.getTime() && typedYes.link?.optedOutAt?.getTime() === now.getTime() && yes.replies[0].text === "Stopped. Write *start* any time." && yes.state.mode === "idle");
    const no = await talk(stop.state, { kind: "button", payload: "stop_no", text: "No, keep them" });
    const other = await talk(stop.state, { kind: "text", text: "what jobs do you have" });
    check("stop: anything but yes is Kept. and the deck comes back as it was", no.replies[0].text === "Kept." && no.state.mode === "deck" && no.state.deck?.at === 1 && no.state.before === undefined && !no.link && other.replies[0].text === "Kept." && !other.link);

    const askState: ConversationState = { mode: "ask", ask: { applicationId: "app_a", kind: "answers", index: 0, keys: ["q"] }, updatedAt: now.toISOString() };
    const stopInAsk = await talk(askState, { kind: "text", text: "stop" });
    const keptAsk = await talk(stopInAsk.state, { kind: "text", text: "no" });
    check("stop: STOP goes through while a question is open (it is not taken as the answer), and No returns to the question", stopInAsk.state.mode === "confirm_stop" && stopInAsk.state.before === "ask" && record.asked.length === 0 && keptAsk.state.mode === "ask" && keptAsk.state.ask?.applicationId === "app_a");

    const stoppedAt = new Date("2026-12-02T10:00:00Z");
    const start = await talk({ mode: "idle", updatedAt: now.toISOString() }, { kind: "text", text: "start" }, { optedOutAt: stoppedAt });
    check("start: after STOP, start clears optedOutAt and says Back on", start.link?.optedOutAt === null && start.replies[0].text === copy.started("08:30"));
    const anyMessage = await talk(null, { kind: "text", text: "jobs" }, { optedOutAt: stoppedAt });
    check("start: any other message after STOP clears it too, and is answered (the deck)", anyMessage.link?.optedOutAt === null && anyMessage.replies[0].buttons?.[0].id === "apply:x2");
    const stopAgain = await talk(null, { kind: "text", text: "stop" }, { optedOutAt: stoppedAt });
    check("start: STOP again while stopped only says Stopped and changes nothing", stopAgain.replies[0].text === copy.stopped() && !stopAgain.link);

    const pause = await talk(null, { kind: "text", text: "pause 3 days" });
    const week = await talk(null, { kind: "text", text: "Pause for a week" });
    const huge = await talk(null, { kind: "text", text: "pause 500 days" });
    const bare = await talk(null, { kind: "text", text: "pause" });
    check("pause: pause N days sets pausedUntil N days on and says until when", pause.link?.pausedUntil?.getTime() === now.getTime() + 3 * 24 * 3600_000 && pause.replies[0].text === "Paused for 3 days. I'll message you again on 6 Dec.");
    check("pause: a week is 7 days, the most is 90, a bare pause asks how long and changes nothing", week.link?.pausedUntil?.getTime() === now.getTime() + 7 * 24 * 3600_000 && huge.link?.pausedUntil?.getTime() === now.getTime() + 90 * 24 * 3600_000 && bare.replies[0].text === copy.pauseHow() && !bare.link);
    const resume = await talk(null, { kind: "text", text: "resume" }, { pausedUntil: new Date("2026-12-06T00:00:00Z") });
    check("pause: start or resume ends a pause", resume.link?.pausedUntil === null);
    const idleYes = await talk({ mode: "idle", updatedAt: now.toISOString() }, { kind: "text", text: "yes" });
    check("consent: yes with no STOP waiting is not a stop", !idleYes.link && idleYes.replies.every((reply) => reply.text !== copy.stopped()));
    check(
      "consent: the plain words (stop asking is the ask's own later, not a stop)",
      readConsentWord({ kind: "text", text: "Stop." })?.type === "stop" && readConsentWord({ kind: "text", text: "UNSUBSCRIBE" })?.type === "stop" && readConsentWord({ kind: "text", text: "stop asking" }) === null && readConsentWord({ kind: "text", text: "pause 2 weeks" })?.type === "pause",
    );
    check("consent: consentStep alone (Y6's fast path) returns nothing for other words", Object.keys(consentStep({ state: null, message: { kind: "text", text: "why does this fit" }, optedOutAt: null, pausedUntil: null, morningAt: "08:30", timezone: IST, now })).length === 0);
  }

  // end to end on the memory store: STOP and yes stop the next drop; start brings the morning and the drops back; pause N days
  {
    let clock = zonedInstant("2026-12-08", "11:00", IST);
    const memory = memoryStore(() => clock);
    const { sent, client } = recordingClient(memory, () => clock);
    const phone = "+919876500001";
    const plan: DayPlan = { day: "2026-12-08", morning: "2026-12-08T03:00:00.000Z", sentMorning: true, sentDrops: 0 };
    memory.links.set("ana", y5Link("ana", { phone, plan }));
    const feed = hourlyJobs(() => clock);
    const record = { applied: [] as string[], skipped: [] as string[], asked: [] as string[] };
    const conversation = stubConversation(() => clock, record);
    const inbound = {
      store: memory.store,
      client,
      allow: async () => true,
      onLinked: (link: LinkRow, message: InboundMessage) => handleLinkedMessage(link, message, { store: memory.store, client, conversation, track: async () => undefined }),
      now: () => clock,
    };
    const nudge = { store: memory.store, client, loadView: async () => ({ jobs: [y5Job("a"), y5Job("b")], total: 5, released: 5, more: false }), track: async () => undefined, pace, newestJobAt: feed.newestJobAt, loadFresh: feed.loadFresh, now: () => clock };
    const say = (text: string, n: number) => handleInbound({ wamid: `wamid.IN.${n}`, from: phone, kind: "text", text, timestamp: n }, inbound);
    const runUntil = async (until: Date) => {
      for (; clock.getTime() < until.getTime(); clock = new Date(clock.getTime() + 5 * 60_000)) await runNudge(nudge);
    };

    await say("STOP", 1);
    await say("yes", 2);
    check("e2e: STOP then yes in the chat stores optedOutAt", memory.links.get("ana")?.optedOutAt?.getTime() === clock.getTime());
    const afterStop = sent.length;
    await runUntil(zonedInstant("2026-12-09", "08:00", IST));
    check("e2e: a stopped user gets neither the next drop nor the next morning", sent.length === afterStop);
    await say("start", 3);
    check("e2e: start opts back in", memory.links.get("ana")?.optedOutAt === null && sent.at(-1)?.text === copy.started("08:30"));
    const afterStart = sent.length;
    await runUntil(zonedInstant("2026-12-10", "00:00", IST));
    const back = sent.slice(afterStart);
    check("e2e: start brings the morning and the drops back", back.filter(isMorning).length === 1 && back.filter(isDrop).length >= 1);

    await say("pause 2 days", 4);
    const pausedUntil = memory.links.get("ana")?.pausedUntil;
    check("e2e: pause 2 days stores pausedUntil", pausedUntil?.getTime() === clock.getTime() + 2 * 24 * 3600_000);
    const afterPause = sent.length;
    await runUntil(zonedInstant("2026-12-13", "00:00", IST));
    const later = sent.slice(afterPause);
    check("e2e: nothing proactive while paused; the drops come back after it ends", later.every((entry) => entry.at.getTime() >= pausedUntil!.getTime()) && later.filter(isDrop).length >= 1);
  }

  // PATCH /api/whatsapp/settings: drops a day and the pause
  {
    const now = zonedInstant("2026-12-03", "11:30", IST);
    const memory = memoryStore(() => now);
    const plan: DayPlan = { day: "2026-12-03", morning: "2026-12-03T03:00:00.000Z", sentMorning: true, sentDrops: 1, sentJobs: ["a"] };
    memory.links.set("alice", y5Link("alice", { plan }));
    const change = (patch: Parameters<typeof changeSettings>[1]) => changeSettings("alice", patch, memory.store, pace, now);
    check("settings: drops a day above the rule (6), below 0 or not whole are refused", (await change({ dropsPerDay: 7 })) === "invalid" && (await change({ dropsPerDay: -1 })) === "invalid" && (await change({ dropsPerDay: 1.5 })) === "invalid" && memory.links.get("alice")?.dropsPerDay === 6);
    const one = await change({ dropsPerDay: 1 });
    const stillOne = dropCheck({ plan: readPlan(memory.links.get("alice")?.plan)!, link: memory.links.get("alice")!, now, pace, outboundToday: 2 });
    check("settings: 1 a day, with one sent already, leaves no drop for the rest of today; the plan keeps the jobs already dropped", one === "ok" && memory.links.get("alice")?.dropsPerDay === 1 && !stillOne.send && stillOne.reason === "drop_limit" && readPlan(memory.links.get("alice")?.plan)?.sentJobs?.join() === "a");
    await change({ dropsPerDay: 0 });
    check("settings: 0 drops a day is stored", memory.links.get("alice")?.dropsPerDay === 0);
    const inThree = new Date(now.getTime() + 3 * 24 * 3600_000).toISOString();
    check(
      "settings: a pause in the past or more than 90 days ahead is refused; one in 3 days is stored; null resumes",
      (await change({ pausedUntil: "2026-12-01T00:00:00Z" })) === "invalid" &&
        (await change({ pausedUntil: new Date(now.getTime() + 91 * 24 * 3600_000).toISOString() })) === "invalid" &&
        (await change({ pausedUntil: inThree })) === "ok" &&
        memory.links.get("alice")?.pausedUntil?.toISOString() === inThree &&
        (await change({ pausedUntil: null })) === "ok" &&
        memory.links.get("alice")?.pausedUntil === null,
    );
  }

  // unlink and forget (the account delete's WhatsApp part), on the memory store
  {
    const memory = memoryStore();
    memory.links.set("alice", y5Link("alice"));
    memory.links.set("bob", y5Link("bob"));
    for (const [n, userId] of ["alice", "alice", "bob", "bob"].entries()) await memory.store.insertMessage({ wamid: `wamid.F${n}`, userId, direction: n % 2 ? "out" : "in", kind: "text" });
    await memory.store.saveCode({ code: "BOBCODE1", userId: "bob", expiresAt: new Date(Date.now() + 600_000) });
    await unlink("alice", memory.store);
    check("unlink: the link row is gone at once, the other user's untouched", !memory.links.has("alice") && memory.links.has("bob"));
    await memory.store.forgetUser("bob");
    check("forget: the user's link, messages and codes are gone; nobody else's messages are touched", !memory.links.has("bob") && [...memory.messages.values()].every((row) => row.userId !== "bob") && memory.codes.size === 0 && [...memory.messages.values()].filter((row) => row.userId === "alice").length === 2);
  }
}

/**
 * Y5: unlink and account delete against Postgres, on a user this script creates and deletes (an example.test address and a
 * +999 number nobody has). Only that user's rows are read or written. Skipped, with a line saying so, without DATABASE_URL.
 */
// ---- Y6: the conversational agent with a stubbed model (docs/whatsapp/TASKS.md#y6)

type ModelCall = { system: string; user: string };

/** The agent's outside world as stubs: three open jobs, one application waiting, a model whose answer each check sets. */
function y6Setup(now: () => Date = () => new Date("2026-12-03T06:00:00Z")) {
  const calls: ModelCall[] = [];
  const record = { applied: [] as string[], skipped: [] as string[], asked: [] as string[], saved: [] as string[] };
  const warnings: string[] = [];
  const traces: AgentTrace[] = [];
  const settings: Array<{ morningAt?: string; dropsPerDay?: number }> = [];
  const swiped = new Set<string>();
  const control = { allow: true, answer: (async () => ({ reply: "Sure.", action: { type: "none" } })) as (call: ModelCall) => Promise<unknown> };
  const jobs = [
    y5Job("x1", { company: "Acme Labs", title: "Backend Engineer", location: "Bengaluru", remoteType: "onsite" }),
    y5Job("x2", { company: "Nimbus", title: "Data Engineer", location: "Remote", remoteType: "remote" }),
    y5Job("x3", { company: "Orbit", title: "Site Reliability Engineer", location: "Pune", remoteType: "hybrid" }),
  ];
  const askInfo: AskInfo = { applicationId: "app_r1", company: "Razorpay", title: "Backend Engineer", questions: [{ key: "city", label: "Which city do you live in?", type: "text", required: true }], link: "https://app.example.test/applications/app_r1" };
  const conversation: ConversationDeps = {
    now,
    loadView: async () => ({ jobs: jobs.filter((job) => !swiped.has(job.id)), total: 3, released: 3, more: false }),
    releaseMore: async () => null,
    apply: async (_userId, jobId) => (record.applied.push(jobId), swiped.add(jobId), { ok: true, applicationId: `app_${jobId}` }),
    skip: async (_userId, jobId) => (record.skipped.push(jobId), swiped.add(jobId), "ok"),
    describeJob: async (id) => {
      const job = jobs.find((candidate) => candidate.id === id);
      return job ? { id, title: job.title, company: job.company } : null;
    },
    jobUrl: () => "https://app.example.test/feed",
    asks: {
      load: async (_userId, applicationId) => (record.asked.push(applicationId), applicationId === "app_r1" ? askInfo : null),
      next: async () => null,
      save: async (input) => (record.saved.push(input.answer ?? ""), "ok"),
      isSensitive: () => false,
    },
  };
  const agent: AgentDeps = {
    model: async (system, user) => {
      const call = { system, user };
      calls.push(call);
      return control.answer(call);
    },
    facts: {
      firstName: async () => "Asha",
      applications: async () => [{ id: "app_r1", company: "Razorpay", title: "Backend Engineer", status: "needs_input", error: null, waitingFor: "answers", updatedAt: new Date("2026-12-02T06:00:00Z") }],
      counts: async () => ({ today: { started: 2, sent: 1 }, yesterday: { started: 3, sent: 2 }, needYou: 1 }),
      limits: async () => ({ appliesLeftToday: 118, inFlight: 2, maxInFlight: 25 }),
    },
    allowModelCall: async () => control.allow,
    updateSettings: async (_userId, patch) => (settings.push(patch), "ok"),
    maxDropsPerDay: 2,
    timeoutMs: 100,
    warn: (what) => warnings.push(what),
    trace: (entry) => traces.push(entry),
  };
  const deckOn = (at: number, over: Partial<ConversationState> = {}): ConversationState => ({ mode: "deck", deck: { jobIds: ["x1", "x2", "x3"], at, shownAt: now().toISOString() }, updatedAt: now().toISOString(), ...over });
  const send = (text: string, state: ConversationState | null, over: Partial<Parameters<typeof respond>[0]> = {}) =>
    respond({ userId: "u6", morningAt: "08:30", state, message: { kind: "text", text }, timezone: IST, dropsPerDay: 2, optedOutAt: null, pausedUntil: null, ...over }, conversation, agent);
  const answer = (reply: string, action: Record<string, unknown>) => {
    control.answer = async () => ({ reply, action });
  };
  return { calls, record, warnings, traces, settings, control, conversation, agent, deckOn, send, answer, now };
}

async function y6Checks() {
  const texts = (turn: Turn) => turn.replies.map((reply) => reply.text);

  // An id the facts did not list is refused, and nothing is applied.
  {
    const s = y6Setup();
    s.answer("Sure.", { type: "apply", jobId: "J9" });
    const turn = await s.send("apply to the one from yesterday", s.deckOn(0));
    check("agent: an invented job ref is refused (no apply, the code's line, agent_refused counted)", s.record.applied.length === 0 && texts(turn)[0] === copy.notFound() && s.traces.at(-1)?.refused === "unknown_job" && s.warnings.includes("agent_refused:unknown_job") && turn.funnel.some((note) => note.step === "whatsapp_agent" && note.detail === "refused:unknown_job"));
    s.answer("Sure.", { type: "apply", jobId: "cm4realLookingJobId01" });
    await s.send("apply to cm4realLookingJobId01", s.deckOn(0));
    check("agent: a raw id, even one that looks real, is refused", s.record.applied.length === 0 && s.traces.at(-1)?.refused === "unknown_job");
    s.answer("Sure.", { type: "application", applicationId: "A7" });
    await s.send("what about my other application", null);
    check("agent: an invented application ref is refused", s.traces.at(-1)?.refused === "unknown_application");
    check("agent: no warning carries the user's words", s.warnings.every((what) => /^agent_[a-z_]+(:[a-z_]+)?$/.test(what)), s.warnings.join());
  }

  // Apply only through swipeRight, with the code's outcome line appended to the model's reply.
  {
    const s = y6Setup();
    s.answer("Sure.", { type: "apply", jobId: "J1" });
    const turn = await s.send("apply to this", s.deckOn(0));
    const lines = texts(turn);
    check("agent: apply on the card on screen goes through swipeRight (deps.apply) once", s.record.applied.join() === "x1");
    check("agent: the model's reply first, then the code's outcome line, then the next card", lines[0] === "Sure." && lines[1] === copy.applying("Acme Labs") && /Nimbus/.test(lines[2] ?? ""), lines.join(" | "));
    check("agent: the apply is recorded as whatsapp_apply and as the agent's action", turn.funnel.some((note) => note.step === "whatsapp_apply" && note.jobId === "x1") && turn.funnel.some((note) => note.step === "whatsapp_agent" && note.detail === "apply"));

    const named = y6Setup();
    named.answer("Okay.", { type: "apply", jobId: "J3" });
    await named.send("apply to the Orbit one", named.deckOn(0));
    check("agent: a job named on its own in the message is applied to", named.record.applied.join() === "x3");

    const vague = y6Setup();
    vague.answer("Okay.", { type: "apply", jobId: "J2" });
    const vagueTurn = await vague.send("apply to the second one", vague.deckOn(0));
    check("agent: a job neither on screen nor named gets its card for the user's own tap, nothing applied", vague.record.applied.length === 0 && texts(vagueTurn)[0] === copy.tapApply() && vagueTurn.replies[1]?.buttons?.[0]?.id === "apply:x2" && vague.traces.at(-1)?.refused === "not_named");

    const all = y6Setup();
    all.answer("Sure, applying to all.", { type: "apply", jobId: "J1" });
    const allTurn = await all.send("sab pe apply kar do", all.deckOn(0));
    check("agent: 'apply to all' in any words is still refused", all.record.applied.length === 0 && texts(allTurn)[0] === copy.applyAll());

    const skip = y6Setup();
    skip.answer("No problem.", { type: "skip", jobId: "J1" });
    const skipTurn = await skip.send("not interested in this one", skip.deckOn(0));
    check("agent: skip goes through the left-swipe path and the next card follows", skip.record.skipped.join() === "x1" && texts(skipTurn)[0] === "No problem." && /Nimbus/.test(texts(skipTurn)[1] ?? ""));
  }

  // 5 Dec: "ask questions bro what is it" opens the waiting application's questions here, not a link to the app.
  {
    const s = y6Setup();
    const stubbed = s.conversation.asks!;
    s.conversation.asks = { ...stubbed, next: async (userId, except) => (except.includes("app_r1") ? null : stubbed.load(userId, "app_r1")) };
    s.answer("Sure, here's the first one.", { type: "answer" });
    const turn = await s.send("Ask questions bro what is it", null);
    check(
      "agent: 'answer' with no ref opens the oldest waiting ask here: the reply, then its first question, ask mode on screen",
      texts(turn)[0] === "Sure, here's the first one." && /Which city do you live in/.test(texts(turn)[1] ?? "") && turn.state.mode === "ask" && turn.state.ask?.applicationId === "app_r1" && s.traces.at(-1)?.applicationId === "app_r1",
      texts(turn).join(" | "),
    );
    const typed = await s.send("Hubli", turn.state);
    check("agent: the next message is the answer, saved without the model", s.record.saved.join() === "Hubli" && s.calls.length === 1, texts(typed).join(" | "));

    const named = y6Setup();
    named.answer("Okay.", { type: "answer", applicationId: "A1" });
    const parked = await named.send("start from the first one", named.deckOn(1));
    check("agent: 'answer' with a ref opens that one and parks the deck beside it", parked.state.mode === "ask" && parked.state.deck?.at === 1 && named.record.asked.includes("app_r1"));
    named.answer("Okay.", { type: "answer", applicationId: "A4" });
    await named.send("answer the other one", null);
    check("agent: an invented application ref for 'answer' is refused", named.traces.at(-1)?.refused === "unknown_application");

    const photo = y6Setup();
    const photoAsk: AskInfo = { applicationId: "app_photo", company: "TIAA", title: "Analyst", questions: [{ key: "q_photo", label: "Photo", type: "file", required: true }], link: "https://app.example.test/applications/app_photo" };
    const base = photo.conversation.asks!;
    photo.conversation.asks = { ...base, load: async (userId, id) => (id === "app_photo" ? photoAsk : base.load(userId, id)), next: async (userId, except) => (!except.includes("app_photo") ? photoAsk : except.includes("app_r1") ? null : base.load(userId, "app_r1")) };
    photo.answer("Sure.", { type: "answer" });
    const passed = await photo.send("Ask", null);
    check(
      "agent: a photo-only application first in line is named (no link) and the next one's question opens",
      /TIAA\*'s form wants a file uploaded \(Photo\)/.test(texts(passed)[1] ?? "") && /Which city do you live in/.test(texts(passed)[2] ?? "") && passed.state.ask?.applicationId === "app_r1" && !texts(passed).join(" ").includes("http"),
      texts(passed).join(" | "),
    );

    const none = y6Setup();
    none.conversation.asks = { ...none.conversation.asks!, load: async () => null, next: async () => null };
    none.answer("Sure.", { type: "answer" });
    const nothing = await none.send("any questions for me?", null);
    check("agent: 'answer' with nothing waiting says so", texts(nothing).at(-1) === copy.nothingWaiting() && nothing.state.mode === "idle");

    check(
      "agent: the app's 'Your agent needs…' is said as 'I need…'",
      firstPerson("Your agent needs an answer from you. Your agent's question is short; the agent is on it.") === "I need an answer from you. My question is short; I am on it.",
      firstPerson("Your agent needs an answer from you. Your agent's question is short; the agent is on it."),
    );
  }

  // The fast path: ask mode, STOP, pause and taps never reach the model.
  {
    const s = y6Setup();
    const asking: ConversationState = { mode: "ask", ask: { applicationId: "app_r1", kind: "answers", index: 0, keys: ["city"], answered: [], misses: 0 }, history: [{ role: "user", text: "hi", at: s.now().toISOString() }], updatedAt: s.now().toISOString() };
    const answered = await s.send("my secret answer is Hubli 4412", asking);
    check("agent: in ask mode the message is the answer, saved as typed, and the model is never called", s.calls.length === 0 && s.record.saved.join() === "my secret answer is Hubli 4412");
    check("agent: the answer is never written to the history", JSON.stringify(answered.state.history ?? []) === JSON.stringify(asking.history) && !JSON.stringify(answered.state).includes("Hubli"));
    const stop = await s.send("STOP", s.deckOn(0));
    check("agent: STOP never calls the model and asks to confirm", s.calls.length === 0 && stop.state.mode === "confirm_stop");
    const yes = await s.send("yes", stop.state);
    check("agent: the STOP confirmation never calls the model", s.calls.length === 0 && Boolean(yes.link?.optedOutAt));
    const pause = await s.send("pause for a week", s.deckOn(0));
    check("agent: 'pause for a week' is consent's (code), not the model's", s.calls.length === 0 && Boolean(pause.link?.pausedUntil));
    await respond({ userId: "u6", morningAt: "08:30", state: s.deckOn(0), message: { kind: "button", payload: "skip:x1" }, timezone: IST, dropsPerDay: 2 }, s.conversation, s.agent);
    await s.send("jobs", null);
    check("agent: taps and the known words ('jobs') never call the model", s.calls.length === 0 && s.record.skipped.join() === "x1" && s.traces.every((entry) => entry.path === "fast"));
  }

  // The reply check: a company, role or number not in the facts replaces the reply with the help line.
  {
    const s = y6Setup();
    s.answer("*Flipkart* has a better role for you.", { type: "none" });
    const turn = await s.send("anything better?", s.deckOn(0));
    check("agent: a reply naming a company not in the facts is replaced by the help line", texts(turn).join() === copy.unknown() && s.traces.at(-1)?.replaced === true);
    s.answer("You have 47 applications waiting.", { type: "status" });
    const numbers = await s.send("how's it going", null);
    check("agent: a number not in the facts is dropped; status still gets the code's own numbers", !texts(numbers).join(" ").includes("47") && texts(numbers)[0]?.startsWith("Today: 2 started, 1 sent. Yesterday: 2 sent.") === true, texts(numbers).join(" | "));
    s.answer("Here's where things stand.", { type: "status" });
    const status = await s.send("Status", null);
    check(
      "agent: status is the model's lead-in, then the code's numbers and who waits, with how to answer here",
      texts(status)[0] === "Here's where things stand." && texts(status)[1] === copy.statusLine({ started: 2, sent: 1 }, { started: 3, sent: 2 }, 2, ["Razorpay"], 1) && (texts(status)[1] ?? "").includes("*Razorpay*") && /2 in progress/.test(texts(status)[1] ?? ""),
      texts(status).join(" | "),
    );
    check("agent: the model is told what the chat already sends on its own", s.calls.at(-1)?.user.includes("each time an application is sent") === true);
    s.answer("*Razorpay* needs one answer from you for the *Backend Engineer* role; 1 is waiting on you. Answer in the app: https://app.example.test/feed", { type: "application", applicationId: "A1" });
    const grounded = await s.send("what happened with Razorpay", null);
    check("agent: a reply from the facts is kept as written", /^\*Razorpay\* needs one answer/.test(texts(grounded)[0] ?? "") && s.traces.at(-1)?.applicationId === "app_r1", texts(grounded).join());
    s.answer("Kyunki aap *Acme Labs* ke Backend Engineer role ke liye fit ho: You run Docker and Kubernetes at work.", { type: "none" });
    const hinglish = await s.send("yeh mere liye kyun sahi hai", s.deckOn(0));
    check("agent: a Hinglish reply from the facts is kept", /^Kyunki/.test(texts(hinglish)[0] ?? ""), texts(hinglish).join());
    check("agent: the model sees the first name, never contact data", s.calls.at(-1)?.user.includes("Asha") === true && !/@|\+91|phone|email/i.test(s.calls.at(-1)?.user ?? "x"));
  }

  // Timeout, error and a bad schema fall back to the help line; the conversation goes on.
  {
    const s = y6Setup();
    s.control.answer = () => new Promise((resolve) => setTimeout(() => resolve({ reply: "late", action: { type: "none" } }), 400));
    const late = await s.send("why does this one fit me", s.deckOn(0));
    check("agent: a model slower than WHATSAPP_AGENT_TIMEOUT_MS gives the help line and keeps the deck", texts(late).join() === copy.unknown() && late.state.mode === "deck" && s.traces.at(-1)?.fallback === "timeout");
    s.control.answer = async () => {
      throw new Error("Vertex request failed after 1 tries (status 503)");
    };
    const broken = await s.send("why does this one fit me", s.deckOn(0));
    check("agent: a model error gives the help line", texts(broken).join() === copy.unknown() && s.traces.at(-1)?.fallback === "error");
    s.control.answer = async () => ({ reply: 5, action: { type: "launch_rockets" } });
    const bad = await s.send("why does this one fit me", s.deckOn(0));
    s.control.answer = async () => {
      throw new Error("callJson failed validation: reply expected string");
    };
    const badFromGateway = await s.send("why does this one fit me", s.deckOn(0));
    check("agent: a reply that fails the schema (here or in callJson) gives the help line", texts(bad).join() === copy.unknown() && texts(badFromGateway).join() === copy.unknown() && s.traces.slice(-2).every((entry) => entry.fallback === "schema"));
    check("agent: WHATSAPP_AGENT_TIMEOUT_MS defaults to 8000", agentTimeoutMs() === 8000);
  }

  // The day's model calls: past whatsapp_model_calls_per_user_per_day, rules only and the app link.
  {
    const s = y6Setup();
    s.control.allow = false;
    const capped = await s.send("why does this one fit me", null);
    check("agent: past the daily model-call cap the model is not called; rules only, with the app link", s.calls.length === 0 && texts(capped).join() === copy.unknown() && s.traces.at(-1)?.path === "cap");
    const inDeck = await s.send("why does this one fit me", s.deckOn(0));
    check("agent: past the cap in a deck, the help line and the same card", texts(inDeck)[0] === copy.unknown() && inDeck.replies[1]?.buttons?.[0]?.id === "apply:x1");
    check("rules: whatsapp_model_calls_per_user_per_day is 60 in config/rules.json", whatsappRules().modelCallsPerDay === 60);
  }

  // History: 6 messages, each cut to 500, long digit runs masked, gone after 24 hours of silence.
  {
    const s = y6Setup();
    s.answer("Happy to help.", { type: "none" });
    let state: ConversationState | null = null;
    for (const text of ["hello there", "my number is 9876543210 call me", "x".repeat(900), "what next"]) state = (await s.send(text, state)).state;
    const history = state?.history ?? [];
    check("history: keeps the last 6 messages", history.length === HISTORY_TURNS && history[history.length - 1].role === "agent");
    check("history: runs of 6 or more digits are masked", history.some((entry) => entry.text.includes("••••••••••")) && !JSON.stringify(history).includes("9876543210"));
    check("history: each message is cut to 500 characters", history.every((entry) => entry.text.length <= 500) && history.some((entry) => entry.text.length === 500));
    check("history: maskDigits leaves short numbers alone", maskDigits("2 jobs, code 12345, id 123456") === "2 jobs, code 12345, id ••••••");
    const later = () => new Date("2026-12-04T07:00:00Z");
    check("history: expires after 24 hours of silence", liveHistory(state, later()).length === 0 && liveHistory(state, s.now()).length === HISTORY_TURNS);
    const t = y6Setup(later);
    t.answer("Hi again.", { type: "none" });
    const fresh = await t.send("hi", state);
    check("history: the model is not shown expired turns, and the new history starts over", (fresh.state.history ?? []).length === 2 && !(t.calls[0]?.user ?? "").includes("what next"));
    const kept = await s.send("tell me more", state);
    check("history: the model sees the live turns", (s.calls.at(-1)?.user ?? "").includes("what next") && (kept.state.history ?? []).length === HISTORY_TURNS);
    check("history: the state with history still reads back (Zod)", readState(JSON.parse(JSON.stringify(kept.state)))?.history?.length === HISTORY_TURNS);
  }

  // Settings and pause through their code and bounds; the filter for this session only.
  {
    const s = y6Setup();
    s.answer("Sure.", { type: "set_morning", time: "7:30" });
    const morning = await s.send("message me at 7:30 instead", null);
    check("agent: set_morning goes through the settings code with HH:mm, and the line is the code's", s.settings[0]?.morningAt === "07:30" && texts(morning).join(" ") === `Sure. ${copy.morningSet("07:30")}`);
    s.answer("Sure.", { type: "set_drops", drops: 5 });
    const drops = await s.send("send me 5 jobs during the day", null);
    check("agent: set_drops above the rule is refused without touching the settings", s.settings.length === 1 && texts(drops).join() === copy.settingBad());
    s.answer("Okay.", { type: "pause", days: 7 });
    const pause = await s.send("ek hafte ke liye band karo", null);
    check("agent: pause N days writes pausedUntil through the link, with consent's own line", pause.link?.pausedUntil?.getTime() === s.now().getTime() + 7 * 24 * 3600_000 && texts(pause)[1] === copy.paused(7, "10 Dec"), texts(pause).join(" | "));
    s.answer("Okay.", { type: "pause", days: 400 });
    const tooLong = await s.send("pause for a year or so", null);
    check("agent: a pause past 90 days is refused", !tooLong.link?.pausedUntil);

    s.answer("Here are the remote ones.", { type: "filter", filter: { remote: true } });
    const remote = await s.send("only remote ones", s.deckOn(0));
    check("agent: filter narrows the deck to the matching jobs", remote.replies[1]?.buttons?.[0]?.id === "apply:x2" && remote.state.filter?.remote === true && remote.state.deck?.jobIds.join() === "x2");
    const tapped = await respond({ userId: "u6", morningAt: "08:30", state: remote.state, message: { kind: "button", payload: "skip:x2" }, timezone: IST, dropsPerDay: 2 }, s.conversation, s.agent);
    check("agent: the filter holds for the session: after the last remote job the set ends, Acme and Orbit not shown", texts(tapped).join() === copy.endOfSet() && tapped.state.mode === "idle" && !tapped.state.filter);
    s.answer("Theek hai.", { type: "filter", filter: { place: "Bangalore" } });
    const bangalore = await s.send("mujhe Bangalore wali jobs chahiye", null);
    check("agent: a place filter matches the city's other spelling (Bangalore, Bengaluru)", bangalore.replies[1]?.buttons?.[0]?.id === "apply:x1" && bangalore.state.filter?.place === "Bangalore");
    const n = y6Setup();
    n.answer("Here's another.", { type: "next_job" });
    const next = await n.send("kuch aur dikhao", n.deckOn(0));
    check("agent: next_job shows the next card without swiping this one", next.state.deck?.at === 1 && next.replies[1]?.buttons?.[0]?.id === "apply:x2" && n.record.skipped.length === 0);
  }

  // The chat end to end with the agent: typing dots first, the agent's note recorded, no text in any warning.
  {
    const s = y6Setup();
    const memory = memoryStore(s.now);
    memory.links.set("u6", y5Link("u6", { state: s.deckOn(0) }));
    const order: string[] = [];
    const notes: string[] = [];
    const warned: string[] = [];
    s.control.answer = async () => (order.push("model"), { reply: "It fits because you run Docker and Kubernetes at work.", action: { type: "none" } });
    const client = {
      markRead: async (_wamid: string, options?: { typing?: boolean }) => void order.push(options?.typing ? "typing" : "read"),
      sendText: async () => (order.push("send"), "w"),
      sendButtons: async () => (order.push("send"), "w"),
      sendList: async () => (order.push("send"), "w"),
    };
    await handleLinkedMessage(memory.links.get("u6")!, { wamid: "wamid.Y6.1", from: "+919800012345", kind: "text", text: "why does this one fit me", timestamp: s.now() } as unknown as InboundMessage, {
      store: memory.store,
      client,
      conversation: s.conversation,
      agent: s.agent,
      track: async (note) => void notes.push(`${note.step}:${note.detail}`),
      warn: (what) => warned.push(what),
    });
    check("chat: the typing dots go out before the model is called, the reply after", order.join() === "typing,model,send", order.join());
    check("chat: the agent's note is recorded (whatsapp_agent:none) and the state keeps the history", notes.includes("whatsapp_agent:none") && readState(memory.links.get("u6")?.state)?.history?.length === 2);
  }
}

// ---- Y13: a resume from a WhatsApp document (docs/whatsapp-onboarding/TASKS.md#y13)

const PDF = (size = 2000) => {
  const bytes = new Uint8Array(size);
  bytes.set(new TextEncoder().encode("%PDF-1.7\n"));
  return bytes;
};

/** A fetch that answers Graph's media lookup and then the bytes, recording every URL and whether it carried our token. */
function mediaFetch(script: { meta: Array<Record<string, unknown> | number>; bytes: Array<Uint8Array | number> }) {
  const calls: Array<{ url: string; token: boolean }> = [];
  let metaN = 0;
  let bytesN = 0;
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({ url, token: headers.get("authorization") === "Bearer test-token-not-real" });
    if (url.startsWith("https://graph.facebook.com/")) {
      const next = script.meta[Math.min(metaN++, script.meta.length - 1)];
      return typeof next === "number" ? new Response("{}", { status: next }) : new Response(JSON.stringify(next), { status: 200 });
    }
    const next = script.bytes[Math.min(bytesN++, script.bytes.length - 1)];
    return typeof next === "number" ? new Response("gone", { status: next }) : new Response(next as unknown as BodyInit, { status: 200 });
  }) as typeof fetch;
  return { impl, calls };
}

async function y13Checks() {
  // 1. The webhook keeps what a document needs, and the sender's WhatsApp name, for the queue only.
  {
    const body = {
      entry: [{ changes: [{ field: "messages", value: {
        contacts: [{ wa_id: "919876543210", profile: { name: "Asha Rao" } }],
        messages: [
          { id: "wamid.D1", from: "919876543210", timestamp: "1700000000", type: "document", document: { id: "1234567890123456", mime_type: "application/pdf", sha256: "x", filename: "Asha Resume.pdf", caption: "my cv", file_size: 245000 } },
          { id: "wamid.D2", from: "919876543210", timestamp: "1700000001", type: "text", text: { body: "hi" } },
        ],
      } }] }],
    };
    const [doc, text] = parseEvents(body).messages;
    check("y13 webhook: a document parses to its media id, mime, size and the sender's name", doc?.kind === "document" && doc.mediaId === "1234567890123456" && doc.mime === "application/pdf" && doc.size === 245000 && doc.name === "Asha Rao", JSON.stringify(doc));
    check("y13 webhook: the filename and caption are not kept", !JSON.stringify(doc).includes("Asha Resume") && !JSON.stringify(doc).includes("my cv"));
    check("y13 webhook: a text from the same sender carries the name too", text?.kind === "text" && text.name === "Asha Rao");
    const bare = parseEvents({ entry: [{ changes: [{ value: { messages: [{ id: "wamid.D3", from: "919876543210", type: "document", document: { id: "99" } }] } }] }] }).messages[0];
    check("y13 webhook: a document with no mime, size or contact still parses", bare?.kind === "document" && bare.mediaId === "99" && bare.mime === undefined && bare.size === undefined && bare.name === undefined);
  }

  // 2. downloadMedia: two Graph calls with our token, only to Meta's hosts, 5 MB, a PDF, one retry on an expired URL.
  {
    const memory = memoryStore();
    const good = "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1&ext=1";
    {
      const f = mediaFetch({ meta: [{ url: good, mime_type: "application/pdf", file_size: 2000 }], bytes: [PDF()] });
      const bytes = await createClient({ store: memory.store, fetchImpl: f.impl }).downloadMedia("1234567890123456");
      check("y13 download: the media lookup then the bytes, both with the token", bytes.length === 2000 && f.calls.length === 2 && f.calls[0].url === "https://graph.facebook.com/v25.0/1234567890123456" && f.calls.every((c) => c.token), JSON.stringify(f.calls));
    }
    const failsWith = async (kind: string, script: Parameters<typeof mediaFetch>[0], mediaId = "1234567890123456") => {
      const f = mediaFetch(script);
      try {
        await createClient({ store: memory.store, fetchImpl: f.impl }).downloadMedia(mediaId);
        return { ok: false, calls: f.calls };
      } catch (error) {
        return { ok: error instanceof MediaError && error.kind === kind, calls: f.calls };
      }
    };
    for (const host of ["https://evil.example.com/x.pdf", "https://fbcdn.net.evil.example/x", "http://media.fbcdn.net/x"]) {
      const r = await failsWith("download_failed", { meta: [{ url: host, file_size: 10 }], bytes: [PDF()] });
      check(`y13 download: ${host} is refused and never gets the token`, r.ok && r.calls.every((c) => c.url.startsWith("https://graph.facebook.com/")), JSON.stringify(r.calls));
    }
    for (const host of ["https://mmg.whatsapp.net/d/f/x.enc", "https://scontent.xx.fbcdn.net/x"]) {
      const f = mediaFetch({ meta: [{ url: host, file_size: 2000 }], bytes: [PDF()] });
      const bytes = await createClient({ store: memory.store, fetchImpl: f.impl }).downloadMedia("5");
      check(`y13 download: Meta's own host ${new URL(host).hostname} is accepted`, bytes.length === 2000);
    }
    const sized = await failsWith("too_big", { meta: [{ url: good, file_size: 6_000_000 }], bytes: [PDF()] });
    check("y13 download: a file Meta says is over 5 MB is refused before the bytes are fetched", sized.ok && sized.calls.length === 1);
    const big = await failsWith("too_big", { meta: [{ url: good }], bytes: [PDF(5_000_001)] });
    check("y13 download: a body over 5 MB is refused", big.ok);
    const word = await failsWith("not_pdf", { meta: [{ url: good, file_size: 100 }], bytes: [new TextEncoder().encode("PK\u0003\u0004 word file")] });
    check("y13 download: a body not starting with %PDF is refused", word.ok);
    {
      const f = mediaFetch({ meta: [{ url: good, file_size: 2000 }, { url: `${good}&fresh=1`, file_size: 2000 }], bytes: [404, PDF()] });
      const bytes = await createClient({ store: memory.store, fetchImpl: f.impl }).downloadMedia("7");
      check("y13 download: an expired URL is fetched again once from the media id", bytes.length === 2000 && f.calls.filter((c) => c.url.startsWith("https://graph.facebook.com/")).length === 2 && f.calls.length === 4);
    }
    const twice = await failsWith("download_failed", { meta: [{ url: good, file_size: 2000 }], bytes: [404, 404] });
    check("y13 download: failing twice is download_failed, with no third try", twice.ok && twice.calls.length === 4);
    const lookup = await failsWith("download_failed", { meta: [500], bytes: [PDF()] });
    check("y13 download: a failed media lookup is download_failed", lookup.ok);
    const odd = await failsWith("download_failed", { meta: [{ url: good }], bytes: [PDF()] }, "../me");
    check("y13 download: a media id that is not digits is refused without a call", odd.ok && odd.calls.length === 0);
  }

  // 3. The webhook's mime and size, checked before anything is queued.
  check("y13 document: a Word file is not_pdf", documentProblem({ mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 1000 }) === "not_pdf");
  check("y13 document: a PDF over 5 MB is too_big", documentProblem({ mime: "application/pdf", size: 5_000_001 }) === "too_big");
  check("y13 document: a PDF of 1 MB, or with no size given, passes", documentProblem({ mime: "application/pdf", size: 1_000_000 }) === null && documentProblem({ mime: "application/pdf" }) === null);
  check("y13 document: no mime at all is not_pdf", documentProblem({}) === "not_pdf");

  // 4. The whatsapp-resume job: download, read, prescan, then one internal event into the user's inbound group.
  {
    const run = async (download: () => Promise<Uint8Array>, ingest: (bytes: Uint8Array) => { ok: true } | { ok: false; failure: string }) => {
      const events: Array<{ event: Record<string, unknown>; group: string }> = [];
      const ingested: Array<{ userId: string; size: number; options: Record<string, unknown> }> = [];
      const prescans: string[] = [];
      const outcome = await readWhatsAppResume({ userId: "asha", mediaId: "123", group: "grp-asha", emailLater: true }, {
        download: async () => download(),
        ingest: async (userId, bytes, options) => (ingested.push({ userId, size: bytes.length, options: { ...options } }), ingest(bytes)),
        nameOf: async () => "Asha Rao",
        isTest: async () => false,
        prescan: async (userId) => void prescans.push(userId),
        notify: async (event, group) => void events.push({ event: { ...event }, group }),
      });
      return { outcome, events, ingested, prescans };
    };
    const ok = await run(async () => PDF(), () => ({ ok: true }));
    check("y13 job: a read resume is ingested with emailLater and the WhatsApp name, prescanned, then resume_read", ok.outcome === "resume_read" && ok.ingested[0]?.size === 2000 && ok.ingested[0].options.emailLater === true && ok.ingested[0].options.nameFallback === "Asha Rao" && ok.ingested[0].options.isTest === false && ok.prescans.join() === "asha" && ok.events.length === 1 && ok.events[0].event.internal === "resume_read" && ok.events[0].event.userId === "asha" && ok.events[0].group === "grp-asha", JSON.stringify(ok));
    for (const kind of ["too_big", "not_pdf", "download_failed"] as const) {
      const r = await run(async () => { throw new MediaError(kind); }, () => ({ ok: true }));
      check(`y13 job: a download that is ${kind} sends resume_failed ${kind}, nothing ingested`, r.outcome === `resume_failed:${kind}` && r.ingested.length === 0 && r.prescans.length === 0 && r.events[0]?.event.internal === "resume_failed" && r.events[0].event.failure === kind);
    }
    const thrown = await run(async () => { throw new Error("socket hang up"); }, () => ({ ok: true }));
    check("y13 job: any other download error is download_failed", thrown.events[0]?.event.failure === "download_failed");
    for (const failure of ["no_text", "parse_failed", "nothing_found", "no_name", "read_failed"]) {
      const r = await run(async () => PDF(), () => ({ ok: false, failure }));
      check(`y13 job: a resume the reader fails on (${failure}) is resume_failed read_failed, no prescan`, r.events[0]?.event.failure === "read_failed" && r.prescans.length === 0);
    }
    const crash = await run(async () => PDF(), () => { throw new Error("model down"); });
    check("y13 job: the reader throwing is read_failed too", crash.events[0]?.event.failure === "read_failed");
  }

  // 5. What each event says in the chat (TDD 5: W6a to W6d).
  check("y13 copy: resume_read says the resume is updated", resumeEventReply({ internal: "resume_read", userId: "u" }) === copy.resumeUpdated);
  check("y13 copy: each failure has its own line", resumeEventReply({ internal: "resume_failed", userId: "u", failure: "not_pdf" }) === copy.resumeNotPdf && resumeEventReply({ internal: "resume_failed", userId: "u", failure: "too_big" }) === copy.resumeTooBig && resumeEventReply({ internal: "resume_failed", userId: "u", failure: "read_failed" }) === copy.resumeUnreadable && resumeEventReply({ internal: "resume_failed", userId: "u", failure: "download_failed" }) === copy.resumeNotReceived);
  check("y13 copy: the lines are the TDD's", copy.resumeNotPdf.startsWith("Please send it as a PDF.") && copy.resumeTooBig === "That file is over 5 MB. Please send a smaller PDF." && copy.resumeNotReceived === "That file didn't come through. Please send it again." && copy.resumeReceived === "Got it. I'm reading it now.");

  // 6. A linked user sends a document (S3): Replace or No, then the job.
  {
    const memory = memoryStore();
    const link: LinkRow = { userId: "asha", phone: "+919876543210", linkedAt: new Date(), optedOutAt: null, pausedUntil: null, timezone: "Asia/Kolkata", morningAt: "09:00", dropsPerDay: 3, lastInboundAt: new Date(), lastOutboundAt: null, ignored: 0, state: null, plan: null };
    memory.links.set("asha", link);
    const sent: Array<{ kind: string; text: string; ids: string[] }> = [];
    const queued: Array<{ userId: string; mediaId: string; phone: string }> = [];
    const record = { applied: [] as string[], skipped: [] as string[], asked: [] as string[] };
    const client = {
      markRead: async () => undefined,
      sendText: async (_t: SendTarget, text: string) => (sent.push({ kind: "text", text, ids: [] }), "w"),
      sendButtons: async (_t: SendTarget, text: string, buttons: Array<{ id: string; title: string }>) => (sent.push({ kind: "buttons", text, ids: buttons.map((b) => b.id) }), "w"),
      sendList: async (_t: SendTarget, text: string) => (sent.push({ kind: "list", text, ids: [] }), "w"),
    };
    const chat = { store: memory.store, client, conversation: stubConversation(() => new Date(), record), track: async () => undefined, readResume: async (userId: string, mediaId: string, phone: string) => void queued.push({ userId, mediaId, phone }) };
    const msg = (extra: Partial<InboundMessage>): InboundMessage => ({ wamid: `wamid.S3.${sent.length}`, from: "+919876543210", kind: "document", timestamp: 1, ...extra });

    await handleLinkedMessage(link, msg({ mediaId: "555", mime: "application/pdf", size: 1000 }), chat);
    check("y13 chat: a PDF from a linked user asks Replace or No", sent[0]?.kind === "buttons" && sent[0].text === copy.replaceResume && sent[0].ids.join() === "resume_replace:555,resume_keep" && queued.length === 0, JSON.stringify(sent));
    sent.length = 0;
    await handleLinkedMessage(link, msg({ kind: "button", payload: "resume_replace:555", text: "Replace" }), chat);
    check("y13 chat: Replace queues the job for that media id and says it is reading", queued.length === 1 && queued[0].mediaId === "555" && queued[0].userId === "asha" && queued[0].phone === "+919876543210" && sent[0]?.text === copy.resumeReceived);
    sent.length = 0;
    await handleLinkedMessage(link, msg({ kind: "button", payload: "resume_keep", text: "No" }), chat);
    check("y13 chat: No keeps the resume", sent[0]?.text === copy.resumeKept && queued.length === 1);
    sent.length = 0;
    await handleLinkedMessage(link, msg({ mediaId: "556", mime: "application/msword", size: 1000 }), chat);
    check("y13 chat: a Word file gets W6a and asks nothing", sent.length === 1 && sent[0].text === copy.resumeNotPdf);
    sent.length = 0;
    await handleLinkedMessage(link, msg({ mediaId: "557", mime: "application/pdf", size: 9_000_000 }), chat);
    check("y13 chat: a PDF over 5 MB gets W6b", sent.length === 1 && sent[0].text === copy.resumeTooBig);
    sent.length = 0;
    await handleLinkedMessage(link, msg({ kind: "button", payload: "resume_replace:../x", text: "Replace" }), chat);
    check("y13 chat: a Replace with a media id that is not digits queues nothing", queued.length === 1);
    sent.length = 0;
    const { readResume: _off, ...without } = chat;
    void _off;
    await handleLinkedMessage(link, msg({ mediaId: "558", mime: "application/pdf", size: 1000 }), without);
    check("y13 chat: without the resume queue (switched off) a document goes on to the conversation as before", !sent.some((s) => s.ids.includes("resume_keep")));
  }

  // Y12: "Stop messages" on the Account card for a user who signs in with the number (no Unlink): optedOutAt, as STOP.
  {
    const memory = memoryStore();
    const at = new Date("2026-12-05T10:00:00Z");
    memory.links.set("bo", { userId: "bo", phone: "+919800000001", linkedAt: at, optedOutAt: null, pausedUntil: null, timezone: "Asia/Kolkata", morningAt: "08:30", dropsPerDay: 2, lastInboundAt: null, lastOutboundAt: null, ignored: 0, state: null, plan: null });
    const stop = await changeSettings("bo", { stopped: true }, memory.store, undefined, at);
    check("y12 settings: stopped true writes optedOutAt (the card's Stop messages)", stop === "ok" && memory.links.get("bo")?.optedOutAt?.getTime() === at.getTime());
    const start = await changeSettings("bo", { stopped: false }, memory.store, undefined, at);
    check("y12 settings: stopped false clears it (Start messages)", start === "ok" && memory.links.get("bo")?.optedOutAt === null);
  }
}

async function y5DatabaseChecks() {
  if (!process.env.DATABASE_URL) {
    console.log("skip db: DATABASE_URL is not set, so unlink and account delete were not run on a real test user");
    return;
  }
  const { db } = await import("../src/lib/db");
  const { prismaStore } = await import("../src/modules/whatsapp/store");
  const { deleteAccount } = await import("../src/modules/account");
  const id = `wa-y5-test-${Date.now().toString(36)}`;
  const phone = `+999${String(Date.now()).slice(-9)}`;
  const counts = () => Promise.all([db.whatsAppLink.count({ where: { userId: id } }), db.whatsAppMessage.count({ where: { userId: id } }), db.whatsAppLinkCode.count({ where: { userId: id } })]);
  try {
    await db.user.create({ data: { id, email: `${id}@example.test` } });
    await prismaStore.upsertLink(id, phone, new Date());
    await unlink(id, prismaStore);
    check("db: unlink deletes the link row at once", (await prismaStore.findLinkByUser(id)) === null);

    await prismaStore.upsertLink(id, phone, new Date());
    await prismaStore.insertMessage({ wamid: `test.${id}.in`, userId: id, direction: "in", kind: "text" });
    await prismaStore.insertMessage({ wamid: `test.${id}.out`, userId: id, direction: "out", kind: "template:swipeapply_drop" });
    await prismaStore.saveCode({ code: makeCode(), userId: id, expiresAt: new Date(Date.now() + 600_000) });
    await prismaStore.bumpIgnored(id);
    await prismaStore.bumpIgnored(id);
    const ignored = (await prismaStore.findLinkByUser(id))?.ignored;
    await prismaStore.touchInbound(id, new Date());
    const reset = (await prismaStore.findLinkByUser(id))?.ignored;
    await prismaStore.updateConsent(id, { optedOutAt: new Date(), pausedUntil: null });
    const stopped = (await prismaStore.findLinkByUser(id))?.optedOutAt !== null;
    check("db: the store counts outbound rows, bumps and resets ignored, and writes optedOutAt", (await prismaStore.countOutboundSince(id, new Date(Date.now() - 3600_000))) === 1 && ignored === 2 && reset === 0 && stopped);
    const before = await counts();
    await deleteAccount(id);
    const after = await counts();
    const user = await db.user.findUnique({ where: { id }, select: { id: true } });
    check("db: account delete leaves no WhatsAppLink, WhatsAppMessage or WhatsAppLinkCode row (there were 1, 2, 1)", before.join() === "1,2,1" && after.join() === "0,0,0" && user === null, `before ${before.join()}, after ${after.join()}`);
  } finally {
    await db.whatsAppMessage.deleteMany({ where: { userId: id } });
    await db.whatsAppLinkCode.deleteMany({ where: { userId: id } });
    await db.user.deleteMany({ where: { id } });
    await db.$disconnect();
  }
}

async function main() {
  // ---- the switch and the number helpers
  check("the flag is on in this test", whatsappEnabled());
  delete process.env.WHATSAPP_ENABLED;
  check("the flag is off unless WHATSAPP_ENABLED=1", !whatsappEnabled());
  process.env.WHATSAPP_ENABLED = "1";
  check("phone normalised to E.164", normalizePhone("+91 98765-43210") === "+919876543210" && normalizePhone("919876543210") === "+919876543210");
  check("a short or non-numeric phone is refused", normalizePhone("12345") === null && normalizePhone("abc") === null && normalizePhone(null) === null);
  const masked = maskPhone("+919876543210");
  check("the number is shown masked, last three digits only", masked === "+91 ••••• ••210" && !masked.includes("9876"), masked);
  check("the phone key is not the number and is stable", phoneKey("+919876543210") === phoneKey("+919876543210") && !phoneKey("+919876543210").includes("9876543210") && phoneKey("+919876543210") !== phoneKey("+919876543211"));
  check("a stored state that does not fit reads as null", readState({ mode: "weird" }) === null && readState(null) === null && readState({ mode: "idle", updatedAt: new Date().toISOString() })?.mode === "idle");
  check("a stored plan reads through the schema", readPlan({ day: "2026-12-01", morning: new Date().toISOString(), drops: [], sentMorning: false, sentDrops: 0 }) !== null && readPlan({ day: 1 }) === null);

  // ---- the signature
  const raw = JSON.stringify(textPayload("wamid.AAA", "919876543210", "hello"));
  const good = sign(raw, process.env.WHATSAPP_APP_SECRET!);
  check("signature: good", verifySignature(raw, good));
  check("signature: a tampered body is refused", !verifySignature(raw.replace("hello", "hellp"), good));
  check("signature: a wrong secret is refused", !verifySignature(raw, sign(raw, "another-secret")));
  check("signature: no header, a bare hex and a short header are refused", !verifySignature(raw, null) && !verifySignature(raw, good.slice("sha256=".length)) && !verifySignature(raw, "sha256=abc"));
  const savedSecret = process.env.WHATSAPP_APP_SECRET;
  delete process.env.WHATSAPP_APP_SECRET;
  check("signature: no app secret set refuses everything", !verifySignature(raw, good));
  process.env.WHATSAPP_APP_SECRET = savedSecret;
  check("challenge: the right token echoes the challenge", verifyChallenge({ mode: "subscribe", token: "test-verify-token-not-real", challenge: "12345" }) === "12345");
  check("challenge: a wrong token, wrong mode or missing parts are refused", verifyChallenge({ mode: "subscribe", token: "nope", challenge: "1" }) === null && verifyChallenge({ mode: "unsubscribe", token: "test-verify-token-not-real", challenge: "1" }) === null && verifyChallenge({ mode: "subscribe", token: null, challenge: "1" }) === null);

  // ---- parsing recorded payloads
  const text = parseEvents(textPayload("wamid.T1", "919876543210", "Join K7Q4M9XA"));
  check("parse: a text message", text.messages.length === 1 && text.messages[0].kind === "text" && text.messages[0].text === "Join K7Q4M9XA" && text.messages[0].from === "+919876543210" && text.messages[0].wamid === "wamid.T1" && text.messages[0].timestamp === 1764576000);
  const button = parseEvents(metaBody({ messages: [{ from: "919876543210", id: "wamid.B1", timestamp: "1764576001", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "apply:job_1", title: "Apply" } } }] }));
  check("parse: a button reply", button.messages[0]?.kind === "button" && button.messages[0].payload === "apply:job_1" && button.messages[0].text === "Apply");
  const quick = parseEvents(metaBody({ messages: [{ from: "919876543210", id: "wamid.B2", timestamp: "1764576002", type: "button", button: { payload: "show_me", text: "Show me" } }] }));
  check("parse: a template quick-reply tap", quick.messages[0]?.kind === "button" && quick.messages[0].payload === "show_me");
  const list = parseEvents(metaBody({ messages: [{ from: "919876543210", id: "wamid.L1", timestamp: "1764576003", type: "interactive", interactive: { type: "list_reply", list_reply: { id: "opt_3", title: "Platform", description: "x" } } }] }));
  check("parse: a list reply", list.messages[0]?.kind === "list" && list.messages[0].payload === "opt_3" && list.messages[0].text === "Platform");
  const flow = parseEvents(metaBody({ messages: [{ from: "919876543210", id: "wamid.F1", timestamp: "1764576004", type: "interactive", interactive: { type: "nfm_reply", nfm_reply: { response_json: "{}" } } }] }));
  check("parse: a flow completion", flow.messages[0]?.kind === "flow");
  const doc = parseEvents(metaBody({ messages: [{ from: "919876543210", id: "wamid.D1", timestamp: "1764576005", type: "document", document: { id: "m1" } }, { from: "919876543210", id: "wamid.I1", timestamp: "1764576006", type: "image" }] }));
  check("parse: a document and an unknown type", doc.messages[0]?.kind === "document" && doc.messages[1]?.kind === "other");
  const status = parseEvents(metaBody({ statuses: [{ id: "wamid.O1", status: "delivered", timestamp: "1764576010", recipient_id: "919876543210" }, { id: "wamid.O2", status: "failed", errors: [{ code: 131047, title: "Re-engagement message" }] }, { id: "wamid.O3", status: "deleted" }] }));
  check("parse: statuses, a failure with its code, an unknown status skipped", status.statuses.length === 2 && status.statuses[0].status === "delivered" && status.statuses[1].errorCode === "131047" && status.messages.length === 0);
  check("parse: nonsense gives nothing and does not throw", parseEvents(null).messages.length === 0 && parseEvents({ entry: "x" }).messages.length === 0 && parseEvents({ entry: [{ changes: [{ value: { messages: [{ id: 5 }, null] } }] }] }).messages.length === 0);

  // ---- the webhook: signature, one row per wamid, one job per new message
  {
    const memory = memoryStore();
    const queued: InboundJob[] = [];
    const warns: string[] = [];
    const deps = { store: memory.store, enqueue: async (job: InboundJob) => void queued.push(job), warn: (what: string) => void warns.push(what) };
    const body = JSON.stringify(textPayload("wamid.DUP", "919876543210", "Join K7Q4M9XA"));
    check("webhook: a tampered body is 403 and nothing is stored", (await processWebhook(body.replace("Join", "Jion"), sign(body, process.env.WHATSAPP_APP_SECRET!), deps)) === 403 && memory.messages.size === 0 && queued.length === 0);
    check("webhook: no signature is 403", (await processWebhook(body, null, deps)) === 403);
    check("webhook: a good signature is 200, stored and enqueued", (await processWebhook(body, sign(body, process.env.WHATSAPP_APP_SECRET!), deps)) === 200 && memory.messages.size === 1 && queued.length === 1 && queued[0].text === "Join K7Q4M9XA");
    check("webhook: the stored row has no body and no number", (() => { const row = [...memory.messages.values()][0]; return row.kind === "text" && row.direction === "in" && row.userId === null && !JSON.stringify(row).includes("9876543210") && !JSON.stringify(row).includes("K7Q4M9XA"); })());
    check("webhook: the same wamid again is 200, stored once, enqueued once", (await processWebhook(body, sign(body, process.env.WHATSAPP_APP_SECRET!), deps)) === 200 && memory.messages.size === 1 && queued.length === 1);
    await memory.store.insertMessage({ wamid: "wamid.OUT1", userId: null, direction: "out", kind: "text" });
    const statusBody = JSON.stringify(metaBody({ statuses: [{ id: "wamid.OUT1", status: "failed", errors: [{ code: 131047 }] }] }));
    check("webhook: a status updates the outbound row with the code only", (await processWebhook(statusBody, sign(statusBody, process.env.WHATSAPP_APP_SECRET!), deps)) === 200 && memory.messages.get("wamid.OUT1")?.status === "failed" && memory.messages.get("wamid.OUT1")?.error === "131047");
    const junk = "not json at all";
    check("webhook: a signed body that is not JSON is 200 and dropped", (await processWebhook(junk, sign(junk, process.env.WHATSAPP_APP_SECRET!), deps)) === 200 && warns.includes("body_not_json"));
    const broken: typeof deps = { ...deps, store: { ...memory.store, insertMessage: async () => { throw new Error("database down"); } } };
    const body2 = JSON.stringify(textPayload("wamid.X2", "919876543210", "hi"));
    check("webhook: a store failure is still only 200 or 403", (await processWebhook(body2, sign(body2, process.env.WHATSAPP_APP_SECRET!), broken)) === 200 && warns.includes("message_not_handled"));
    check("webhook: no warning carries a number or a text", warns.every((line) => !/\d{8}/.test(line) && !line.includes("Join")));
    delete process.env.WHATSAPP_ENABLED;
    const before = memory.messages.size;
    check("webhook: switched off, a POST is 200 and dropped (even unsigned)", (await processWebhook(body2, null, deps)) === 200 && memory.messages.size === before && queued.length === 1);
    process.env.WHATSAPP_ENABLED = "1";
    const known = memoryStore();
    known.addUser("u1");
    await known.store.upsertLink("u1", "+919876543210", new Date());
    const linkedBody = JSON.stringify(textPayload("wamid.KNOWN", "919876543210", "jobs"));
    await processWebhook(linkedBody, sign(linkedBody, process.env.WHATSAPP_APP_SECRET!), { ...deps, store: known.store });
    check("webhook: a message from a linked number is stored against its user", known.messages.get("wamid.KNOWN")?.userId === "u1");
  }

  // ---- Y17: the typing dots from the webhook, before the queue; the job's receivedAt; the timing line
  {
    const memory = memoryStore();
    const order: string[] = [];
    const reads: Array<{ wamid: string; typing?: boolean }> = [];
    const queued: InboundJob[] = [];
    const deps = {
      store: memory.store,
      enqueue: async (job: InboundJob) => void (order.push("enqueue"), queued.push(job)),
      markRead: async (wamid: string, options?: { typing?: boolean }) => void (order.push("read"), reads.push({ wamid, typing: options?.typing })),
    };
    const body = JSON.stringify(textPayload("wamid.Y17A", "919876543210", "hi"));
    const before = Date.now();
    check("y17 webhook: a new message is 200 and marked read with the dots", (await processWebhook(body, sign(body, process.env.WHATSAPP_APP_SECRET!), deps)) === 200 && reads.length === 1 && reads[0].wamid === "wamid.Y17A" && reads[0].typing === true);
    check("y17 webhook: the dots go before the queue", order[0] === "read" && order.includes("enqueue"));
    check("y17 webhook: the job carries receivedAt from the webhook's clock", typeof queued[0]?.receivedAt === "number" && queued[0].receivedAt! >= before && queued[0].receivedAt! <= Date.now());
    const statusBody = JSON.stringify(metaBody({ statuses: [{ id: "wamid.Y17A", status: "delivered" }] }));
    await processWebhook(statusBody, sign(statusBody, process.env.WHATSAPP_APP_SECRET!), deps);
    check("y17 webhook: a status is not marked read", reads.length === 1);
    check("y17 webhook: a 403 marks nothing", (await processWebhook(body, null, deps)) === 403 && reads.length === 1);
    const failing = { ...deps, markRead: async () => { throw new Error("meta down"); } };
    const body2 = JSON.stringify(textPayload("wamid.Y17B", "919876543210", "hello"));
    check("y17 webhook: a failed markRead still stores, enqueues and answers 200", (await processWebhook(body2, sign(body2, process.env.WHATSAPP_APP_SECRET!), failing)) === 200 && memory.messages.has("wamid.Y17B") && queued.length === 2);
    const hanging = { ...deps, markRead: () => new Promise<void>(() => undefined) };
    const body3 = JSON.stringify(textPayload("wamid.Y17C", "919876543210", "hey"));
    const raced = await Promise.race([processWebhook(body3, sign(body3, process.env.WHATSAPP_APP_SECRET!), hanging), new Promise((resolve) => setTimeout(() => resolve("stuck"), 4000))]);
    check("y17 webhook: a markRead that never answers does not hold the 200 past its cap", raced === 200 && queued.length === 3);
    delete process.env.WHATSAPP_ENABLED;
    const readsBefore = reads.length;
    await processWebhook(body, null, deps);
    check("y17 webhook: switched off, nothing is marked read", reads.length === readsBefore);
    process.env.WHATSAPP_ENABLED = "1";
    const noRead = { store: memoryStore().store, enqueue: async (job: InboundJob) => void queued.push(job) };
    const body4 = JSON.stringify(textPayload("wamid.Y17D", "919876543210", "hi"));
    check("y17 webhook: without markRead bound (no token on the web) it works as before", (await processWebhook(body4, sign(body4, process.env.WHATSAPP_APP_SECRET!), noRead)) === 200 && queued.length === 4);
    const line = inboundTiming({ kind: "text", timestamp: 1_000, receivedAt: 1_001_500 }, 1_002_100, 1_004_600);
    check("y17 timing: meta to webhook, the queue and the handling, in seconds", line === "whatsapp timing (text): meta→webhook 1.5s, queue 0.6s, handled 2.5s");
    check("y17 timing: without receivedAt or Meta's time it says so", inboundTiming({ kind: "button", timestamp: 0 }, 5_000, 6_000) === "whatsapp timing (button): meta→webhook ?, queue ?, handled 1.0s");
    check("y17 timing: the line carries no number or text", !/\d{8}/.test(line) && !line.includes("hi"));
  }

  // ---- the link code
  {
    const memory = memoryStore();
    memory.addUser("alice");
    memory.addUser("bob");
    memory.addUser("tester", true);
    const now = new Date("2026-12-01T10:00:00Z");
    const made = await createLinkCode("alice", memory.store, now);
    check("code: 8 characters from the 32-letter alphabet", /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/.test(made.code), made.code);
    check("code: valid 15 minutes", made.expiresAt.getTime() - now.getTime() === 15 * 60_000);
    check("code: the wa.me link has Join and the code typed in", made.url === `https://wa.me/15550001111?text=Join%20${made.code}`, String(made.url));
    check("code: a thousand codes are 8 characters and mostly different", (() => { const set = new Set(Array.from({ length: 1000 }, () => makeCode())); return set.size > 995 && [...set].every((c) => c.length === 8); })());
    check("parseJoin: Join, any case and spacing, a full stop", parseJoin("Join K7Q4M9XA") === "K7Q4M9XA" && parseJoin("  join k7q4m9xa. ") === "K7Q4M9XA" && parseJoin("JOIN   K7Q4M9XA") === "K7Q4M9XA");
    check("parseJoin: anything else is not a join", parseJoin("join") === null && parseJoin("Join K7Q4M9X") === null && parseJoin("please join K7Q4M9XA now") === null && parseJoin(undefined) === null);

    const first = await claimLink("+919876543210", made.code, memory.store, new Date(now.getTime() + 60_000));
    check("claim: the owner's code binds the number", first.ok && first.userId === "alice" && memory.links.get("alice")?.phone === "+919876543210");
    const second = await claimLink("+919876543210", made.code, memory.store, new Date(now.getTime() + 90_000));
    check("claim: the same code a second time is refused (used)", !second.ok && second.reason === "code_used");
    const racing = await createLinkCode("alice", memory.store, now);
    const both = await Promise.all([claimLink("+919876543210", racing.code, memory.store, now), claimLink("+919876543210", racing.code, memory.store, now)]);
    check("claim: two messages with one code link at most once", both.filter((result) => result.ok).length === 1);
    const lateCode = await createLinkCode("bob", memory.store, now);
    const late = await claimLink("+919811112222", lateCode.code, memory.store, new Date(now.getTime() + 16 * 60_000));
    check("claim: an expired code is refused", !late.ok && late.reason === "code_expired" && !memory.links.has("bob"));
    const bobCode = await createLinkCode("bob", memory.store, now);
    const foreign = await claimLink("+919876543210", bobCode.code, memory.store, now);
    check("claim: another user's code from a number already linked to someone else is refused", !foreign.ok && foreign.reason === "number_in_use" && !memory.links.has("bob"));
    check("claim: a refused claim does not spend the code", (await memory.store.findCode(bobCode.code))?.usedAt === null);
    const unknown = await claimLink("+919811112222", "ZZZZZZZZ", memory.store, now);
    check("claim: an unknown code is refused", !unknown.ok && unknown.reason === "unknown_code");
    check("claim: a bad number is refused", (await claimLink("12", bobCode.code, memory.store, now)).ok === false);
    const newer = await createLinkCode("bob", memory.store, now);
    check("code: a newer code cancels the earlier unused one", (await memory.store.findCode(bobCode.code)) === null && (await memory.store.findCode(newer.code)) !== null);
    const bobOk = await claimLink("+919811112222", newer.code, memory.store, now);
    check("claim: a different user links a different number", bobOk.ok && memory.links.get("bob")?.phone === "+919811112222");
    const gone = await createLinkCode("ghost", memory.store, now);
    check("claim: a code whose user no longer exists is refused", (await claimLink("+919833334444", gone.code, memory.store, now)).ok === false);

    const testCode = await createLinkCode("tester", memory.store, now);
    const stranger = await claimLink("+919855556666", testCode.code, memory.store, now);
    check("claim: a test profile is refused for a number not in WHATSAPP_TEST_NUMBERS", !stranger.ok && stranger.reason === "test_number" && !memory.links.has("tester"));
    check("claim: that refusal did not spend the code", (await memory.store.findCode(testCode.code))?.usedAt === null);
    const listed = await claimLink("+91 90000 00001", testCode.code, memory.store, now);
    check("claim: a test profile links a listed number (any spelling)", listed.ok && memory.links.get("tester")?.phone === "+919000000001");
    await unlink("alice", memory.store);
    check("unlink: the link row, and the number with it, is gone", !memory.links.has("alice"));
    const spare = await createLinkCode("bob", memory.store, now);
    await unlink("bob", memory.store);
    check("unlink: the user's unused codes are gone too", (await memory.store.findCode(spare.code)) === null && !memory.links.has("bob"));
  }

  // ---- the inbound flow: join, refusal, stranger once a day, a linked user
  {
    const memory = memoryStore();
    memory.addUser("alice");
    const sent: Array<{ to: string; userId: string | null; text: string }> = [];
    const warns: string[] = [];
    const seen = new Map<string, number>();
    const deps = {
      store: memory.store,
      client: { sendText: async (target: { to: string; userId: string | null }, body: string) => (sent.push({ to: target.to, userId: target.userId, text: body }), "wamid.sent") },
      allow: async (key: string, max: number) => ((seen.set(key, (seen.get(key) ?? 0) + 1), (seen.get(key) ?? 0) <= max)),
      now: () => new Date("2026-12-01T10:00:00Z"),
      warn: (what: string) => void warns.push(what),
    };
    const message = (wamid: string, from: string, textBody: string) => ({ wamid, from, kind: "text" as const, text: textBody, timestamp: 1 });
    const stranger = "+919700000001";
    check("stranger: the first message gets the one link line", (await handleInbound(message("w1", stranger, "hello"), deps)) === "stranger_replied" && sent.length === 1 && sent[0].text === copy.stranger() && sent[0].userId === null && sent[0].text.includes("https://app.example.test/account"));
    check("stranger: the second message the same day gets nothing", (await handleInbound(message("w2", stranger, "hello?"), deps)) === "stranger_silent" && sent.length === 1);
    check("stranger: another number gets its own line", (await handleInbound(message("w3", "+919700000002", "hi"), deps)) === "stranger_replied" && sent.length === 2);
    check("stranger: a button tap or a file is treated the same, no job cards", (await handleInbound({ wamid: "w4", from: "+919700000003", kind: "button", payload: "apply:job_1", timestamp: 1 }, deps)) === "stranger_replied" && sent.at(-1)?.text === copy.stranger());
    const made = await createLinkCode("alice", memory.store, deps.now());
    const before = sent.length;
    check("join: a good code links and welcomes with the morning time", (await handleInbound(message("w5", stranger, `Join ${made.code}`), deps)) === "linked" && memory.links.get("alice")?.phone === stranger && sent.length === before + 1 && sent.at(-1)?.text === copy.linked("08:30") && sent.at(-1)?.userId === "alice");
    check("join: the welcome text carries no number", !/d{8}/.test(sent.at(-1)?.text ?? ""));
    check("join: the same code again is refused with one line", (await handleInbound(message("w6", stranger, `Join ${made.code}`), deps)) === "refused" && sent.at(-1)?.text === copy.codeRefused());
    check("join: a wrong code is refused with the same line", (await handleInbound(message("w7", "+919700000009", "Join ABCDEFGH"), deps)) === "refused" && sent.at(-1)?.text === copy.codeRefused());
    for (let attempt = 0; attempt < 6; attempt += 1) await handleInbound(message(`wr${attempt}`, "+919700000010", "Join ABCDEFGH"), deps);
    check("join: refusal replies are limited to 5 a day to one number", sent.filter((line) => line.to === "+919700000010").length === 5);
    const count = sent.length;
    check("linked user: a message opens the window and gets no stranger line", (await handleInbound(message("w8", stranger, "jobs"), deps)) === "linked_user" && sent.length === count && memory.links.get("alice")?.lastInboundAt?.toISOString() === "2026-12-01T10:00:00.000Z");
    check("no warning carries a number or a text", warns.every((line) => !/\d{8}/.test(line)));
    const failing = { ...deps, client: { sendText: async () => { throw new WhatsAppSendError("window_closed", "131047"); } } };
    check("a reply that fails to send is logged by kind and does not throw", (await handleInbound(message("w9", "+919700000020", "hello"), failing)) === "stranger_replied" && warns.includes("reply_not_sent:window_closed") && warns.every((line) => !line.includes("9700000020")));
  }

  // ---- the Graph client against a stubbed fetch
  {
    const memory = memoryStore();
    const calls: Array<{ url: string; body: Record<string, unknown>; auth: string | null }> = [];
    let reply: { status: number; json: unknown } = { status: 200, json: { messages: [{ id: "wamid.NEW1" }] } };
    const stub = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)), auth: new Headers(init?.headers).get("authorization") });
      return new Response(JSON.stringify(reply.json), { status: reply.status });
    }) as typeof fetch;
    const client = createClient({ store: memory.store, fetchImpl: stub, now: () => new Date("2026-12-01T10:00:00Z") });
    const to = { to: "+919876543210", userId: "alice" };
    const wamid = await client.sendText(to, "Linked.");
    check("client: sendText posts to the graph URL with the token and the digits only", wamid === "wamid.NEW1" && calls[0].url === "https://graph.facebook.com/v25.0/100200300/messages" && calls[0].auth === "Bearer test-token-not-real" && calls[0].body.to === "919876543210" && calls[0].body.type === "text" && calls[0].body.messaging_product === "whatsapp");
    check("client: the outbound row records the kind and no text", (() => { const row = memory.messages.get("wamid.NEW1"); return row?.direction === "out" && row.kind === "text" && row.userId === "alice" && !JSON.stringify(row).includes("Linked."); })());
    reply = { status: 200, json: { messages: [{ id: "wamid.NEW2" }] } };
    await client.sendButtons(to, "Apply?", [{ id: "a", title: "Apply to this job right now please" }, { id: "b", title: "Skip" }]);
    const buttons = (calls.at(-1)!.body.interactive as { action: { buttons: Array<{ reply: { title: string } }> } }).action.buttons;
    check("client: button titles are cut to 20 characters", buttons[0].reply.title.length <= 20 && buttons[1].reply.title === "Skip");
    check("client: 0 or 4 buttons and 11 list rows are refused", (() => { try { client.sendButtons(to, "x", []); return false; } catch { return true; } })() && (() => { try { client.sendButtons(to, "x", Array.from({ length: 4 }, (_, i) => ({ id: String(i), title: "t" }))); return false; } catch { return true; } })() && (() => { try { client.sendList(to, "x", "Choose", Array.from({ length: 11 }, (_, i) => ({ id: String(i), title: "t" }))); return false; } catch { return true; } })());
    reply = { status: 200, json: { messages: [{ id: "wamid.NEW3" }] } };
    await client.sendList(to, "Which team?", "Choose a team", [{ id: "1", title: "Payments core" }]);
    check("client: a list message", (calls.at(-1)!.body.interactive as { type: string }).type === "list");
    reply = { status: 200, json: { messages: [{ id: "wamid.NEW4" }] } };
    await client.sendTemplate(to, "swipeapply_morning", ["12", "4"], []);
    const template = calls.at(-1)!.body.template as { name: string; components: Array<{ parameters: Array<{ text: string }> }> };
    check("client: a template with its variables, recorded as template:<name>", template.name === "swipeapply_morning" && template.components[0].parameters[1].text === "4" && memory.messages.get("wamid.NEW4")?.kind === "template:swipeapply_morning");
    reply = { status: 400, json: { error: { code: 131047, message: "Re-engagement message", error_data: { details: "secret detail with 919876543210" } } } };
    const closed = await client.sendText(to, "hello").catch((error: unknown) => error);
    check("client: 131047 is window_closed, and the error text carries no number", closed instanceof WhatsAppSendError && closed.kind === "window_closed" && closed.code === "131047" && !closed.message.includes("9876543210"));
    reply = { status: 429, json: { error: { code: 130429 } } };
    check("client: 429 is rate_limited", ((await client.sendText(to, "x").catch((error: unknown) => error)) as WhatsAppSendError).kind === "rate_limited");
    reply = { status: 400, json: { error: { code: 131026 } } };
    check("client: an unreachable number", ((await client.sendText(to, "x").catch((error: unknown) => error)) as WhatsAppSendError).kind === "number_unreachable");
    check("client: classifyError", classifyError(500, null) === "other" && classifyError(400, "131047") === "window_closed" && classifyError(429, undefined) === "rate_limited");
    const saved = process.env.WHATSAPP_ACCESS_TOKEN;
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    check("client: no token set is not_configured, with no call made", await (async () => { const before = calls.length; const error = await client.sendText(to, "x").catch((e: unknown) => e); return error instanceof WhatsAppSendError && error.kind === "not_configured" && calls.length === before; })());
    process.env.WHATSAPP_ACCESS_TOKEN = saved;
    check("client: a number that is not a number is refused before any call", await (async () => { const before = calls.length; const error = await client.sendText({ to: "abc", userId: null }, "x").catch((e: unknown) => e); return error instanceof WhatsAppSendError && calls.length === before; })());
    reply = { status: 200, json: { success: true } };
    await client.markRead("wamid.IN1", { typing: true });
    check("client: markRead with the typing indicator, and it never throws", calls.at(-1)!.body.status === "read" && calls.at(-1)!.body.message_id === "wamid.IN1" && JSON.stringify(calls.at(-1)!.body.typing_indicator) === '{"type":"text"}');
  }

  // ---- Y3: the card, the deck (idle, deck, timeout), the plan and the morning digest
  {
    const job = (id: string, over: Partial<CardJob> = {}): CardJob => ({ id, title: `Role ${id}`, company: `Co ${id}`, location: "Bengaluru", requiredYears: 2, tier: "strong", reason: "You've built Python and Postgres services.", ...over });

    // the card, as drawn on design/whatsapp.html
    const ledgerly = jobCard(job("j1", { company: "Ledgerly", title: "Backend Engineer", reason: "You've built Python and Postgres services; they run payments APIs on both." }), { at: 0, of: 4 });
    check("card: company, role, place and years, the tier in words, then why, as drawn", ledgerly.text === "*Ledgerly*\n*Backend Engineer*\nBengaluru. 2+ years.\nStrong fit.\n\nYou've built Python and Postgres services; they run payments APIs on both.", ledgerly.text);
    check("card: footer is the position and the buttons are Apply, Skip, More carrying the job id", ledgerly.footer === "1 of 4" && ledgerly.buttons.map((b) => b.title).join() === "Apply,Skip,More" && ledgerly.buttons.map((b) => b.id).join() === "apply:j1,skip:j1,more:j1");
    check("card: good fit and stretch in words, no tier and no years leave nothing dangling", jobCard(job("a", { tier: "good" })).text.includes("\nGood fit.\n") && jobCard(job("a", { tier: "stretch" })).text.includes("\nStretch.\n") && jobCard(job("a", { tier: null, requiredYears: null })).text === "*Co a*\n*Role a*\nBengaluru.\n\nYou've built Python and Postgres services.");
    check("card: no match number and no emoji anywhere", !/\d\s*%|score/i.test(ledgerly.text) && !/\p{Extended_Pictographic}/u.test(ledgerly.text));
    check("card: WhatsApp's own markup in a company or role is dropped, one line each", jobCard(job("a", { company: "A*B_C~D", title: "Eng\n*lead*" })).text.startsWith("*ABCD*\n*Eng lead*\n") && plain("a  b\nc") === "a b c");
    check("card: a button id names its job, and nothing else parses", JSON.stringify(parseButtonId("apply:job_9")) === '{"action":"apply","jobId":"job_9"}' && parseButtonId("show_me") === null && parseButtonId("apply:") === null && parseButtonId(undefined) === null);
    check("card: the body stays under WhatsApp's 1024 characters", jobCard(job("a", { reason: "x".repeat(5000), company: "C".repeat(500), title: "T".repeat(500) })).text.length <= 1000);

    // the deck, against a world of stubs
    type World = ReturnType<typeof makeWorld>;
    function makeWorld(open: CardJob[], held: CardJob[] = []) {
      const w = {
        open,
        held,
        swiped: new Map<string, "left" | "right">(),
        clock: new Date("2026-12-03T04:00:00Z"),
        calls: [] as string[],
        applyAs: (() => ({ ok: true, applicationId: "app_1" })) as (id: string) => ApplyOutcome,
        view(): View | null {
          const unswiped = (list: CardJob[]) => list.filter((j) => !w.swiped.has(j.id));
          return { jobs: unswiped(w.open), total: w.open.length + w.held.length, released: w.open.length, more: unswiped(w.held).length > 0 };
        },
      };
      return w;
    }
    const depsFor = (w: World): ConversationDeps => ({
      now: () => w.clock,
      loadView: async () => w.view(),
      releaseMore: async (_user, from) => {
        w.calls.push("release");
        if (from === w.open.length) w.open.push(...w.held.splice(0, 4));
        return w.view();
      },
      apply: async (_user, id) => {
        w.calls.push(`apply:${id}`);
        const result = w.applyAs(id);
        if (result.ok) w.swiped.set(id, "right");
        return result;
      },
      skip: async (_user, id) => {
        w.calls.push(`skip:${id}`);
        if (w.swiped.has(id)) return "already_swiped";
        w.swiped.set(id, "left");
        return "ok";
      },
      describeJob: async (id) => {
        const found = [...w.open, ...w.held].find((j) => j.id === id);
        return found ? { id, title: found.title, company: found.company } : null;
      },
      jobUrl: (found) => `https://app.example.test/j/${found.id}`,
    });
    function session(w: World, initial: ConversationState | null = null) {
      let state = initial;
      const deps = depsFor(w);
      return {
        get state() {
          return state;
        },
        async say(kind: string, text?: string, payload?: string): Promise<Turn> {
          const turn = await converse({ userId: "alice", morningAt: "08:30", state, message: { kind, text, payload } }, deps);
          state = turn.state;
          return turn;
        },
      };
    }
    const isCard = (reply: { text: string; footer?: string } | undefined, company: string, footer: string) => reply?.text.startsWith(`*${company}*\n`) === true && reply.footer === footer;

    {
      const w = makeWorld([job("a"), job("b"), job("c")]);
      const s = session(w);
      let turn = await s.say("text", "jobs");
      check("deck: 'jobs' starts the deck with the first card and its position", turn.replies.length === 1 && isCard(turn.replies[0], "Co a", "1 of 3") && turn.replies[0].buttons?.length === 3 && s.state?.mode === "deck" && s.state.deck?.at === 0 && s.state.deck.jobIds.join() === "a,b,c");
      turn = await s.say("button", "Apply", "apply:a");
      check("deck: Apply ok says it is applying, then shows the next card", turn.replies.length === 2 && turn.replies[0].text === copy.applying("Co a") && isCard(turn.replies[1], "Co b", "2 of 3") && w.calls.join() === "apply:a" && s.state?.deck?.at === 1);
      check("deck: Apply ok is recorded for the funnel with the application id", JSON.stringify(turn.funnel) === '[{"step":"whatsapp_apply","jobId":"a","detail":"app_1"}]');
      turn = await s.say("button", "Skip", "skip:b");
      check("deck: Skip is a left swipe and the next card follows with nothing said", turn.replies.length === 1 && isCard(turn.replies[0], "Co c", "3 of 3") && w.swiped.get("b") === "left" && turn.funnel.length === 0);
      turn = await s.say("button", "More", "more:c");
      check("deck: More sends the job page link, then the same card's buttons again, and swipes nothing", turn.replies.length === 2 && turn.replies[0].text === "https://app.example.test/j/c" && isCard(turn.replies[1], "Co c", "3 of 3") && !w.swiped.has("c") && s.state?.mode === "deck" && s.state.deck?.at === 2);
      turn = await s.say("button", "Apply", "apply:c");
      check("deck: the last Apply says so, then the end of the set and back to idle", turn.replies.length === 2 && turn.replies[1].text === copy.endOfSet() && turn.replies[1].buttons === undefined && s.state?.mode === "idle" && s.state.deck === undefined);
    }

    {
      const w = makeWorld([job("x"), job("y")]);
      const s = session(w);
      await s.say("text", "Show me");
      w.applyAs = () => ({ ok: false, reason: "blocked", rule: "min_match_score" });
      let turn = await s.say("text", "Apply");
      const wording = explainOutcome("blocked", "min_match_score");
      check("deck: Apply blocked says the rule in the app's own words, then the next card", turn.replies.length === 2 && turn.replies[0].text === `${wording.headline}. ${wording.next}` && wording.headline === "Not a close enough match" && isCard(turn.replies[1], "Co y", "2 of 2") && turn.funnel.length === 0);
      w.applyAs = () => ({ ok: false, reason: "blocked", rule: "max_in_flight" });
      turn = await s.say("button", "Apply", "apply:y");
      check("deck: a full queue says so and keeps the same card to try again", turn.replies.length === 2 && turn.replies[0].text.startsWith("Your agent is busy.") && isCard(turn.replies[1], "Co y", "2 of 2") && s.state?.deck?.jobIds[s.state.deck.at] === "y");
      w.applyAs = () => ({ ok: false, reason: "blocked", rule: "an_unknown_rule" });
      turn = await s.say("text", "apply");
      check("deck: a rule with no words never shows its name", turn.replies[0].text.startsWith("Your agent held this one back.") && !turn.replies[0].text.includes("an_unknown_rule"));
      w.applyAs = () => ({ ok: false, reason: "queue_failed" });
      w.swiped.clear();
      turn = await s.say("text", "apply");
      check("deck: an apply that could not start says to try again and keeps the card", turn.replies[0].text === copy.tryAgain() && turn.replies.length === 2 && s.state?.mode === "deck");
      w.applyAs = () => ({ ok: false, reason: "already_swiped" });
      turn = await s.say("text", "apply");
      check("deck: a job already swiped (in the app) moves on without a word", turn.replies.length === 1 && turn.replies[0].buttons !== undefined);
      w.applyAs = () => ({ ok: false, reason: "profile_required" });
      turn = await s.say("text", "apply");
      check("deck: no profile says to finish it and returns to idle", turn.replies.length === 1 && turn.replies[0].text.startsWith("Finish your profile first.") && s.state?.mode === "idle");
    }

    {
      const w = makeWorld([job("p"), job("q"), job("r")]);
      const s = session(w);
      await s.say("text", "jobs");
      w.swiped.set("q", "right"); // applied in the app meanwhile
      const turn = await s.say("button", "Skip", "skip:p");
      check("deck: a swipe in the app removes that job from the next card", isCard(turn.replies[0], "Co r", "3 of 3") && !turn.replies.some((reply) => reply.text.includes("Co q")));
    }

    {
      const w = makeWorld([job("a"), job("b")]);
      const s = session(w);
      await s.say("text", "jobs");
      w.clock = new Date(w.clock.getTime() + DECK_IDLE_MS - 60_000);
      await s.say("text", "apply");
      check("deck: 29 minutes later a bare 'apply' still acts on the card on screen", w.calls.join() === "apply:a");
      w.clock = new Date(w.clock.getTime() + DECK_IDLE_MS + 60_000);
      const stale = await s.say("text", "skip");
      check("timeout: after 30 minutes a bare 'skip' does nothing, the card is not resent, and it is idle", stale.replies.length === 1 && stale.replies[0].text === copy.unknown() && stale.replies[0].buttons === undefined && w.calls.join() === "apply:a" && s.state?.mode === "idle");
      const old = await s.say("button", "Skip", "skip:b");
      check("timeout: a tap on an old card's button is still about that job", w.calls.at(-1) === "skip:b" && old.replies[0].text === copy.endOfSet());
      const w2 = makeWorld([job("a"), job("b"), job("c")]);
      w2.swiped.set("a", "right");
      const s2 = session(w2, { mode: "deck", deck: { jobIds: ["a", "b", "c"], at: 1, shownAt: "2026-12-03T03:00:00.000Z" }, updatedAt: "2026-12-03T03:00:00.000Z" });
      const again = await s2.say("text", "jobs");
      check("timeout: 'jobs' after the timeout starts from the first unswiped", isCard(again.replies[0], "Co b", "1 of 2") && s2.state?.deck?.at === 0);
    }

    {
      const w = makeWorld([job("m")], [job("n1"), job("n2")]);
      const s = session(w);
      await s.say("text", "jobs");
      const turn = await s.say("button", "Apply", "apply:m");
      check("deck: when the released jobs are all swiped the next batch is released and its first card follows", w.calls.includes("release") && turn.replies.length === 2 && isCard(turn.replies[1], "Co n1", "2 of 3") && s.state?.mode === "deck");
      const w2 = makeWorld([job("s")], [job("t")]);
      w2.swiped.set("s", "left");
      const s2 = session(w2);
      const start = await s2.say("text", "jobs");
      check("idle: 'jobs' with every released job swiped releases more instead of saying the set is done", w2.calls.join() === "release" && isCard(start.replies[0], "Co t", "1 of 1"));
    }

    {
      const w = makeWorld([job("a"), job("b"), job("c")]);
      const s = session(w);
      const third = await s.say("text", "2");
      check("idle: a digit starts the deck at that card", isCard(third.replies[0], "Co b", "2 of 3") && s.state?.deck?.at === 1);
      const tap = await session(makeWorld([job("a")])).say("button", "Show me", "show_me");
      check("idle: the digest's 'Show me' button opens the first card", isCard(tap.replies[0], "Co a", "1 of 1"));
      const more = await session(makeWorld([job("a"), job("b")])).say("text", "more");
      check("idle: a bare 'more' is 'jobs'", isCard(more.replies[0], "Co a", "1 of 2"));
      const inDeck = session(w);
      await inDeck.say("text", "jobs");
      const link = await inDeck.say("text", "More");
      check("deck: typing 'more' is the card's More: the link, then the card", link.replies[0].text === "https://app.example.test/j/a" && isCard(link.replies[1], "Co a", "1 of 3"));
      const all = await inDeck.say("text", "apply all");
      check("deck: 'apply all' is refused in words and nothing is applied", all.replies[0].text === "Each one is a real application. Apply on this one?" && isCard(all.replies[1], "Co a", "1 of 3") && !w.calls.some((call) => call.startsWith("apply")));
      const what = await inDeck.say("text", "what is this");
      check("deck: words with no rule bring the card back", what.replies.length === 1 && isCard(what.replies[0], "Co a", "1 of 3"));
      const doc = await inDeck.say("document", undefined, undefined);
      check("deck: a file or a sticker is not an answer", doc.replies.length === 1 && isCard(doc.replies[0], "Co a", "1 of 3") && w.calls.length === 0);
      const unknownIdle = await session(makeWorld([job("a")])).say("text", "hello there");
      check("idle: unknown words get the help line with the app link, state stays idle", unknownIdle.replies[0].text === copy.unknown() && unknownIdle.replies[0].text.includes("https://app.example.test/feed") && unknownIdle.state.mode === "idle");
      const none = makeWorld([]);
      none.view = () => null;
      const noSet = await session(none).say("text", "jobs");
      check("idle: no set today says so, with no card", noSet.replies[0].text === copy.noSet() && noSet.state.mode === "idle");
      const done = makeWorld([job("a")]);
      done.swiped.set("a", "left");
      const end = await session(done).say("text", "jobs");
      check("idle: a set that is all swiped says new ones come as they are posted (no tomorrow)", end.replies[0].text === copy.endOfSet() && !/tomorrow/i.test(end.replies[0].text ?? ""));
      const later = await session(makeWorld([job("a")]), { mode: "ask", ask: { applicationId: "app_9", kind: "code", index: 0, keys: [] }, updatedAt: "2026-12-03T03:59:00.000Z" }).say("text", "jobs");
      check("a stored mode from a later task reads as idle", isCard(later.replies[0], "Co a", "1 of 1"));
    }

    // chat.ts: the whole step for a linked user's message, with a stub client and the memory store
    {
      const memory = memoryStore();
      memory.addUser("alice");
      const code = await createLinkCode("alice", memory.store, new Date("2026-12-03T04:00:00Z"));
      await claimLink("+919876543210", code.code, memory.store, new Date("2026-12-03T04:00:00Z"));
      const w = makeWorld([job("a"), job("b")]);
      const sent: Array<{ kind: string; to: string; text: string; footer?: string; buttons?: string[] }> = [];
      const warns: string[] = [];
      const tracked: string[] = [];
      let reads = 0;
      let failSend: string | null = null;
      const client = {
        markRead: async (_wamid: string, options?: { typing?: boolean }) => void (options?.typing && (reads += 1)),
        sendText: async (target: { to: string }, text: string) => {
          if (failSend) throw new WhatsAppSendError(failSend as "window_closed", "131047");
          return (sent.push({ kind: "text", to: target.to, text }), "w");
        },
        sendButtons: async (target: { to: string }, text: string, buttons: Array<{ id: string; title: string }>, footer?: string) => {
          if (failSend) throw new WhatsAppSendError(failSend as "window_closed", "131047");
          return (sent.push({ kind: "buttons", to: target.to, text, footer, buttons: buttons.map((b) => b.id) }), "w");
        },
        sendList: async (target: { to: string }, text: string, _label: string, rows: Array<{ id: string }>) => (sent.push({ kind: "list", to: target.to, text, buttons: rows.map((r) => r.id) }), "w"),
      };
      const chat = { store: memory.store, client, conversation: depsFor(w), track: async (note: { step: string; jobId: string; detail: string }, userId: string) => void tracked.push(`${note.step}:${note.jobId}:${note.detail}:${userId}`), warn: (what: string) => void warns.push(what) };
      const link = (await memory.store.findLinkByUser("alice"))!;
      await handleLinkedMessage(link, { wamid: "wamid.C1", from: "+919876543210", kind: "button", payload: "show_me", text: "Show me", timestamp: 1 }, chat);
      check("chat: 'Show me' marks the message read with typing, sends the first card with its footer and buttons", reads === 1 && sent.length === 1 && sent[0].kind === "buttons" && sent[0].text.startsWith("*Co a*") && sent[0].footer === "1 of 2" && sent[0].buttons?.join() === "apply:a,skip:a,more:a");
      check("chat: the new state is stored and reads back through the schema", readState((await memory.store.findLinkByUser("alice"))?.state)?.deck?.jobIds.join() === "a,b");
      await handleLinkedMessage((await memory.store.findLinkByUser("alice"))!, { wamid: "wamid.C2", from: "+919876543210", kind: "button", payload: "apply:a", text: "Apply", timestamp: 2 }, chat);
      check("chat: Apply sends 'Applying to' then the next card, and records whatsapp_apply", sent.length === 3 && sent[1].text === copy.applying("Co a") && sent[1].kind === "text" && sent[2].text.startsWith("*Co b*") && tracked.join() === "whatsapp_apply:a:app_1:alice");
      failSend = "window_closed";
      await handleLinkedMessage((await memory.store.findLinkByUser("alice"))!, { wamid: "wamid.C3", from: "+919876543210", kind: "button", payload: "skip:b", text: "Skip", timestamp: 3 }, chat);
      check("chat: a send that fails is logged by kind, never thrown, and the state is still stored", warns.includes("reply_not_sent:window_closed") && readState((await memory.store.findLinkByUser("alice"))?.state)?.mode === "idle");
      check("chat: no log line carries a number", warns.every((line) => !/\d{8}/.test(line)));

      // inbound.ts hands a linked user's message to the conversation, and an opted-out user's to nobody
      const handed: string[] = [];
      const inbound = { store: memory.store, client: { sendText: async () => "w" }, allow: async () => true, onLinked: async (row: { userId: string }) => void handed.push(row.userId), now: () => new Date("2026-12-03T05:00:00Z") };
      await handleInbound({ wamid: "wamid.C4", from: "+919876543210", kind: "text", text: "jobs", timestamp: 4 }, inbound);
      memory.links.get("alice")!.optedOutAt = new Date("2026-12-03T05:00:00Z");
      await handleInbound({ wamid: "wamid.C5", from: "+919876543210", kind: "text", text: "jobs", timestamp: 5 }, inbound);
      check("inbound: a linked user's message goes to the conversation; one who stopped does too (Y5: their message opts them back in)", handed.join() === "alice,alice");
    }

    // schedule.ts: the morning in the user's zone, drawn once a day
    {
      const base = { optedOutAt: null, pausedUntil: null, timezone: "Asia/Kolkata", morningAt: "08:30" };
      check("zone: 08:30 in Kolkata is 03:00 UTC", zonedInstant("2026-12-03", "08:30", "Asia/Kolkata").toISOString() === "2026-12-03T03:00:00.000Z");
      const dayOne = drawPlan(base, new Date("2026-12-03T01:00:00Z"))!;
      const dayTwo = drawPlan(base, new Date("2026-12-04T05:00:00Z"))!;
      check("plan: Kolkata, two different days, 08:30 local both times", dayOne.day === "2026-12-03" && dayOne.morning === "2026-12-03T03:00:00.000Z" && dayTwo.day === "2026-12-04" && dayTwo.morning === "2026-12-04T03:00:00.000Z" && !dayOne.sentMorning);
      const nyWinter = drawPlan({ ...base, timezone: "America/New_York" }, new Date("2026-03-07T15:00:00Z"))!;
      const nySpring = drawPlan({ ...base, timezone: "America/New_York" }, new Date("2026-03-09T15:00:00Z"))!;
      check("plan: New York, either side of the clock change, 08:30 local both days (13:30 UTC then 12:30 UTC)", nyWinter.day === "2026-03-07" && nyWinter.morning === "2026-03-07T13:30:00.000Z" && nySpring.day === "2026-03-09" && nySpring.morning === "2026-03-09T12:30:00.000Z");
      const nz = drawPlan({ ...base, timezone: "Pacific/Auckland", morningAt: "07:15" }, new Date("2026-12-03T20:00:00Z"))!;
      check("plan: the day is the user's own, not UTC's (Auckland is already on the 4th), and the time is theirs", localDay(new Date("2026-12-03T20:00:00Z"), "Pacific/Auckland") === "2026-12-04" && nz.day === "2026-12-04" && nz.morning === "2026-12-03T18:15:00.000Z", nz.morning);
      check("plan: a zone that does not exist falls back to Kolkata instead of breaking", drawPlan({ ...base, timezone: "Mars/Base" }, new Date("2026-12-03T01:00:00Z"))?.morning === "2026-12-03T03:00:00.000Z");
      check("plan: a stored plan for today is kept, the next day's is drawn again", planFor({ ...base, plan: dayOne }, new Date("2026-12-03T10:00:00Z")).changed === false && (() => { const next = planFor({ ...base, plan: dayOne }, new Date("2026-12-04T01:00:00Z")); return next.changed && next.plan?.day === "2026-12-04" && Date.parse(next.plan.morning) - Date.parse(dayOne.morning) === 24 * 3600_000; })());
      check("plan: nothing for a user who stopped", drawPlan({ ...base, optedOutAt: new Date("2026-12-02T00:00:00Z") }, new Date("2026-12-03T01:00:00Z")) === null);
      check("plan: nothing for a paused user, and a plan already stored is cleared", drawPlan({ ...base, pausedUntil: new Date("2026-12-06T00:00:00Z") }, new Date("2026-12-03T01:00:00Z")) === null && (() => { const paused = planFor({ ...base, pausedUntil: new Date("2026-12-06T00:00:00Z"), plan: dayOne }, new Date("2026-12-03T01:00:00Z")); return paused.plan === null && paused.changed; })());
      check("plan: a pause that has ended plans again", drawPlan({ ...base, pausedUntil: new Date("2026-12-02T00:00:00Z") }, new Date("2026-12-03T01:00:00Z")) !== null);
      const at = Date.parse(dayOne.morning);
      check("due: not before the morning, due from it, not after the 3-hour grace, never once sent", due(dayOne, new Date(at - 1)) === null && due(dayOne, new Date(at)) === "morning" && due(dayOne, new Date(at + 3 * 3600_000 - 1)) === "morning" && due(dayOne, new Date(at + 3 * 3600_000)) === null && due({ ...dayOne, sentMorning: true }, new Date(at + 60_000)) === null && due(null, new Date(at)) === null);
    }

    // nudge.ts: the morning digest
    {
      const setup = (over: { lastInboundAt?: Date | null; view?: View | null; optedOut?: boolean; pausedUntil?: Date | null } = {}) => {
        const memory = memoryStore();
        const rows: Array<{ id: string; phone: string }> = [
          { id: "alice", phone: "+919876543210" },
          { id: "bob", phone: "+919811112222" },
          { id: "carol", phone: "+919833334444" },
        ];
        for (const row of rows) memory.links.set(row.id, { userId: row.id, phone: row.phone, linkedAt: new Date("2026-11-20T00:00:00Z"), optedOutAt: row.id === "bob" ? new Date("2026-11-25T00:00:00Z") : null, pausedUntil: row.id === "carol" ? new Date("2026-12-10T00:00:00Z") : null, timezone: "Asia/Kolkata", morningAt: "08:30", dropsPerDay: 2, lastInboundAt: over.lastInboundAt === undefined ? new Date("2026-12-01T00:00:00Z") : over.lastInboundAt, lastOutboundAt: null, ignored: 0, state: null, plan: null });
        const log = { templates: [] as Array<{ to: string; name: string; params: string[]; payloads: string[] }>, buttons: [] as Array<{ to: string; text: string; ids: string[] }>, tracked: [] as string[], warns: [] as string[], viewCalls: [] as string[] };
        let clock = new Date("2026-12-03T03:05:00Z");
        let failWith: "window_closed" | "other" | null = null;
        let failButtons: "window_closed" | null = null;
        let view: View | null = over.view === undefined ? { jobs: [job("a"), job("b"), job("c"), job("d")], total: 12, released: 4, more: true } : over.view;
        const deps = {
          store: memory.store,
          client: {
            sendTemplate: async (target: { to: string }, name: string, params: string[], payloads: string[] = []) => {
              if (failWith) throw new WhatsAppSendError(failWith, failWith === "other" ? "132001" : "131047");
              return (log.templates.push({ to: target.to, name, params, payloads }), "w");
            },
            sendButtons: async (target: { to: string }, text: string, buttons: Array<{ id: string }>) => {
              if (failButtons) throw new WhatsAppSendError(failButtons, "131047");
              return (log.buttons.push({ to: target.to, text, ids: buttons.map((b) => b.id) }), "w");
            },
          },
          loadView: async (userId: string) => (log.viewCalls.push(userId), view),
          track: async (step: string, context: { userId: string; jobId: string; detail: string }) => void log.tracked.push(`${step}:${context.userId}:${context.jobId}:${context.detail}`),
          now: () => clock,
          warn: (what: string) => void log.warns.push(what),
        };
        return { memory, log, deps, setClock: (value: string) => void (clock = new Date(value)), setView: (value: View | null) => void (view = value), failWith: (value: "window_closed" | "other" | null) => void (failWith = value), failButtons: (value: "window_closed" | null) => void (failButtons = value) };
      };
      const planOf = (n: ReturnType<typeof setup>, id: string) => readPlan(n.memory.links.get(id)?.plan);

      const n1 = setup();
      let result = await runNudge(n1.deps);
      check("nudge: a closed window gets the template with the two counts and the Show me payload", result.digests === 1 && n1.log.templates.length === 1 && n1.log.templates[0].name === "swipeapply_morning" && n1.log.templates[0].params.join() === "12,4" && n1.log.templates[0].payloads.join() === "show_me" && n1.log.templates[0].to === "+919876543210" && n1.log.buttons.length === 0);
      check("nudge: the template name and the free-form words are the ones on the Y1 page", MORNING_TEMPLATE === "swipeapply_morning" && copy.digest(12, 4) === "Good morning. 12 jobs fit you today, 4 ready now.");
      check("nudge: the plan is drawn for the user nothing blocks, and only for them", planOf(n1, "alice")?.day === "2026-12-03" && planOf(n1, "alice")?.sentMorning === true && planOf(n1, "bob") === null && planOf(n1, "carol") === null && result.planned === 1);
      check("nudge: an opted-out and a paused user get nothing and their set is not even read", n1.log.viewCalls.join() === "alice" && n1.log.templates.every((t) => t.to === "+919876543210"));
      check("nudge: the digest is recorded for the funnel, once, under the day", n1.log.tracked.join() === "whatsapp_digest:alice:day:2026-12-03:template");
      n1.setClock("2026-12-03T03:10:00Z");
      result = await runNudge(n1.deps);
      check("nudge: the next tick the same day sends nothing again", result.digests === 0 && n1.log.templates.length === 1);
      n1.setClock("2026-12-04T03:10:00Z");
      result = await runNudge(n1.deps);
      check("nudge: the next day draws a new plan and sends again", result.digests === 1 && n1.log.templates.length === 2 && planOf(n1, "alice")?.day === "2026-12-04" && planOf(n1, "alice")?.morning === "2026-12-04T03:00:00.000Z");
      check("nudge: no log line carries a number", n1.log.warns.every((line) => !/\d{8}/.test(line)));

      const n2 = setup({ lastInboundAt: new Date("2026-12-03T02:00:00Z") });
      await runNudge(n2.deps);
      check("nudge: with the window open the digest is the free-form message with the Show me button, no template", n2.log.buttons.length === 1 && n2.log.buttons[0].text === "Good morning. 12 jobs fit you today, 4 ready now." && n2.log.buttons[0].ids.join() === "show_me" && n2.log.templates.length === 0 && n2.log.tracked.join() === "whatsapp_digest:alice:day:2026-12-03:free");

      const n3 = setup({ lastInboundAt: new Date("2026-12-03T02:00:00Z") });
      n3.failButtons("window_closed");
      await runNudge(n3.deps);
      check("nudge: a window that turns out closed falls back to the template", n3.log.buttons.length === 0 && n3.log.templates.length === 1 && n3.log.tracked.join() === "whatsapp_digest:alice:day:2026-12-03:template");

      const n4 = setup({ view: { jobs: [job("a")], total: 1, released: 1, more: false } });
      result = await runNudge(n4.deps);
      check("nudge: a set of fewer than 2 jobs sends no digest, and the day is not asked again", result.digests === 0 && result.skipped === 1 && n4.log.templates.length === 0 && n4.log.buttons.length === 0 && planOf(n4, "alice")?.sentMorning === true && n4.log.tracked.length === 0);
      n4.setView({ jobs: [job("a"), job("b"), job("c")], total: 3, released: 3, more: false });
      n4.setClock("2026-12-03T03:20:00Z");
      await runNudge(n4.deps);
      check("nudge: and it stays quiet that day even if the set grows", n4.log.templates.length === 0);
      const n5 = setup({ view: null });
      await runNudge(n5.deps);
      check("nudge: no set at all sends nothing", n5.log.templates.length === 0 && n5.log.buttons.length === 0);
      const n6 = setup({ view: { jobs: [], total: 5, released: 4, more: true } });
      await runNudge(n6.deps);
      check("nudge: nothing ready to show sends nothing either", n6.log.templates.length === 0);

      const n7 = setup();
      n7.setClock("2026-12-03T02:00:00Z");
      await runNudge(n7.deps);
      check("nudge: before the morning the plan is drawn and nothing is sent", n7.log.templates.length === 0 && planOf(n7, "alice")?.sentMorning === false);
      n7.setClock("2026-12-03T06:30:00Z");
      await runNudge(n7.deps);
      check("nudge: a morning missed by more than 3 hours is not sent late", n7.log.templates.length === 0);

      const n8 = setup();
      n8.failWith("other");
      await runNudge(n8.deps);
      check("nudge: a failed send is logged by kind and code, and tried again next tick", n8.log.warns.includes("digest_not_sent:other:132001") && planOf(n8, "alice")?.sentMorning === false && planOf(n8, "alice")?.morningTries === 1);
      await runNudge(n8.deps);
      await runNudge(n8.deps);
      check("nudge: three failures give the day's digest up", planOf(n8, "alice")?.sentMorning === true && planOf(n8, "alice")?.morningTries === 3);
      n8.failWith(null);
      await runNudge(n8.deps);
      check("nudge: and it does not come back that day", n8.log.templates.length === 0);
      check("nudge: no warning carries a number", n8.log.warns.every((line) => !/\d{8}/.test(line)));
    }

    // PATCH /api/whatsapp/settings, the module side
    {
      const memory = memoryStore();
      memory.links.set("alice", { userId: "alice", phone: "+919876543210", linkedAt: new Date(), optedOutAt: null, pausedUntil: null, timezone: "Asia/Kolkata", morningAt: "08:30", dropsPerDay: 2, lastInboundAt: null, lastOutboundAt: null, ignored: 0, state: null, plan: { day: "2026-12-03", morning: "2026-12-03T03:00:00.000Z", sentMorning: false, sentDrops: 0 } satisfies DayPlan });
      check("settings: a time that is not HH:mm, a zone that does not exist and an empty change are refused", (await changeSettings("alice", { morningAt: "25:00" }, memory.store)) === "invalid" && (await changeSettings("alice", { morningAt: "8:30" }, memory.store)) === "invalid" && (await changeSettings("alice", { timezone: "Mars/Base" }, memory.store)) === "invalid" && (await changeSettings("alice", {}, memory.store)) === "invalid" && memory.links.get("alice")?.morningAt === "08:30");
      check("settings: a user with no link gets no_link", (await changeSettings("ghost", { morningAt: "07:00" }, memory.store)) === "no_link");
      check("settings: a new time and zone are stored and today's unsent morning moves (the drops and jobs already sent stay)", (await changeSettings("alice", { morningAt: "07:00", timezone: "Europe/London" }, memory.store, undefined, new Date("2026-12-03T01:00:00Z"))) === "ok" && memory.links.get("alice")?.morningAt === "07:00" && memory.links.get("alice")?.timezone === "Europe/London" && readPlan(memory.links.get("alice")?.plan)?.morning === "2026-12-03T07:00:00.000Z" && readPlan(memory.links.get("alice")?.plan)?.day === "2026-12-03");
      memory.links.get("alice")!.plan = { day: "2026-12-03", morning: "2026-12-03T03:00:00.000Z", sentMorning: true, sentDrops: 0 };
      await changeSettings("alice", { morningAt: "09:00" }, memory.store);
      check("settings: a change after today's digest went out leaves today's plan alone", readPlan(memory.links.get("alice")?.plan)?.sentMorning === true && memory.links.get("alice")?.morningAt === "09:00");
    }

    // the Graph body for what Y3 sends
    {
      const memory = memoryStore();
      const bodies: Array<Record<string, unknown>> = [];
      const stub = (async (_url: string | URL | Request, init?: RequestInit) => (bodies.push(JSON.parse(String(init?.body))), new Response(JSON.stringify({ messages: [{ id: `wamid.G${bodies.length}` }] }), { status: 200 }))) as typeof fetch;
      const client = createClient({ store: memory.store, fetchImpl: stub });
      const to = { to: "+919876543210", userId: "alice" };
      const card = jobCard(job("a"), { at: 1, of: 4 });
      await client.sendButtons(to, card.text, card.buttons, card.footer);
      const interactive = bodies[0].interactive as { footer?: { text: string }; action: { buttons: Array<{ reply: { id: string; title: string } }> } };
      check("client: the card goes out as interactive buttons with its footer", interactive.footer?.text === "2 of 4" && interactive.action.buttons.length === 3 && interactive.action.buttons[0].reply.id === "apply:a");
      await client.sendButtons(to, "x", [{ id: "show_me", title: "Show me" }]);
      check("client: a message with no footer has none", (bodies[1].interactive as { footer?: unknown }).footer === undefined);
      await client.sendTemplate(to, MORNING_TEMPLATE, ["12", "4"], ["show_me"]);
      const template = bodies[2].template as { name: string; language: { code: string }; components: Array<{ type: string; sub_type?: string; index?: string; parameters: Array<{ type: string; text?: string; payload?: string }> }> };
      check("client: the morning template goes by name with {{1}}, {{2}} and the Show me quick reply's payload", template.name === "swipeapply_morning" && template.language.code === "en" && template.components[0].parameters.map((p) => p.text).join() === "12,4" && template.components[1].sub_type === "quick_reply" && template.components[1].index === "0" && template.components[1].parameters[0].payload === "show_me");
    }

    check("funnel: the WhatsApp steps exist (Y4 adds whatsapp_answer, Y5 whatsapp_drop, Y6 whatsapp_agent, Y14 the onboarding) and are not in the share funnel's report", WHATSAPP_STEPS.join() === "whatsapp_digest,whatsapp_apply,whatsapp_answer,whatsapp_drop,whatsapp_agent,whatsapp_onboard_start,whatsapp_onboard_done,whatsapp_onboard_first_card" && !(FUNNEL_STEPS as readonly string[]).some((step) => step.startsWith("whatsapp")));
  }

  // ---- Y4: questions (cards.question, the ask mode), the outbox (questions, results, window_closed) and the Yesterday line
  {
    const LINK = (id: string) => `https://app.example.test/applications/${id}`;
    const q = (key: string, over: Partial<AskQuestion> = {}): AskQuestion => ({ key, label: `Label of ${key}`, type: "text", required: true, ...over });
    const ctx = (of = 1, at = 0) => ({ applicationId: "app_q", company: "Ledgerly", role: "Backend Engineer", at, of, link: LINK("app_q") });

    // cards.question: the message type follows the question
    const three = question(q("needs_sponsorship", { type: "radio", options: ["Yes", "No", "Not sure"], label: "Will you need *sponsorship*?" }), ctx(2, 0));
    check("question: 3 short options are reply buttons whose ids carry the application and the option's place, not its text", three.kind === "buttons" && three.buttons.map((b) => b.title).join() === "Yes,No,Not sure" && three.buttons.map((b) => b.id).join() === "opt:app_q:0,opt:app_q:1,opt:app_q:2" && three.footer === "Question 1 of 2");
    check("question: the head names the company and the role, and the form's markup is dropped", three.kind === "buttons" && three.text === "*Ledgerly* asks, for Backend Engineer:\n\nWill you need sponsorship?", three.text);
    const sevenOptions = ["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Mumbai", "Pune", "Remote"];
    const seven = question(q("office", { type: "select", options: sevenOptions }), ctx());
    check("question: 7 options are a list of 7 rows behind a Choose button, no footer for a single question", seven.kind === "list" && seven.rows.length === 7 && seven.label === "Choose" && seven.rows[6].id === "opt:app_q:6" && seven.rows[6].title === "Remote" && seven.footer === undefined);
    const longOption = question(q("why", { type: "radio", options: ["I am authorized to work in India without a visa", "I need a visa"] }), ctx());
    check("question: options too long for a button go in a list, the full words in the row's description", longOption.kind === "list" && longOption.rows[0].title.length <= 24 && longOption.rows[0].description === "I am authorized to work in India without a visa");
    const twelve = question(q("country", { type: "select", options: Array.from({ length: 12 }, (_, i) => `Country ${i + 1}`) }), ctx());
    check("question: more than 10 options is a text prompt listing them", twelve.kind === "text" && twelve.text.includes("Write one of: Country 1; Country 2") && twelve.text.includes("Country 12."));
    const free = question(q("why_us", { type: "textarea", label: "Why do you want to work here?" }), ctx(3, 2));
    check("question: no options is a free-text prompt with its place in words", free.kind === "text" && free.text.endsWith(`${copy.writeIt()}\nQuestion 3 of 3.`) && free.text.includes("Why do you want to work here?"));
    const code = question(q(CODE_KEY, { label: "Enter the 8-character code" }), ctx());
    check("question: the emailed code gets the code prompt", code.kind === "code" && code.text === "*Ledgerly* emailed you a security code. Write it here and I'll carry on.");
    const upload = question(q("cover_letter_file", { type: "file" }), ctx());
    const picker = question(q("start_date", { type: "date" }), ctx());
    const tick = question(q("ack", { type: "checkbox" }), ctx());
    check("question: a file to upload is the one thing not asked here, said plainly, no link", upload.kind === "app" && upload.text.startsWith("*Ledgerly*'s form wants a file uploaded") && !upload.text.includes("http"));
    check("question: a date is asked as text with an example", picker.kind === "text" && picker.text.includes(copy.writeDate()));
    check("question: a bare tick is Yes or No buttons", tick.kind === "buttons" && tick.buttons.map((b) => b.title).join() === "Yes,No");
    const letter = question(q("cover_letter", { type: "file", label: "Cover letter" }), ctx());
    check("question: a cover letter asked as a file is written here", letter.kind === "text" && letter.text.includes(copy.writeIt()));
    const verify = question(q("employer_account_verified", { type: "select", label: "Verify your email for Acme, then press Done", options: ["Done"] }), ctx());
    check("question: the employer email check is a Done button here", verify.kind === "buttons" && verify.buttons[0].title === "Done" && verify.buttons[0].id === "opt:app_q:0");
    const many = question(q("stack", { type: "checkbox-group", label: "Which do you use?", options: ["Java", "Go", "Python"] }), ctx());
    check("question: select all that apply lists numbered choices and asks for the numbers", many.kind === "text" && many.text.includes("1. Java") && many.text.includes("3. Python") && many.text.includes(copy.writeNumbers()));
    check("question: matchChoices reads numbers and words, and refuses a part that names nothing", matchChoices(["Java", "Go", "Python"], "1, 3")?.join("|") === "Java|Python" && matchChoices(["Java", "Go", "Python"], "go and python")?.join("|") === "Go|Python" && matchChoices(["Java", "Go", "Python"], "1, Rust") === null);
    const optionalTwo = question(q("newsletter_pref", { type: "radio", options: ["Email", "Phone"], required: false }), ctx());
    const optionalThree = question(q("shift", { type: "radio", options: ["Day", "Night", "Any"], required: false }), ctx());
    const optionalText = question(q("portfolio", { required: false }), ctx());
    check("question: an optional question gets a Skip button or row where there is room, else the *skip* line", optionalTwo.kind === "buttons" && optionalTwo.buttons.at(-1)?.id === "qskip:app_q" && optionalThree.kind === "list" && optionalThree.rows.at(-1)?.title === "Skip" && optionalText.kind === "text" && optionalText.text.includes(copy.optional()));
    check("question: an option or a skip id parses back, and a deck button does not", JSON.stringify(parseAskId(askId.option("app_7", 2))) === '{"type":"option","applicationId":"app_7","index":2}' && parseAskId(askId.skip("app_7"))?.type === "skip" && parseAskId(askId.start("app_7"))?.type === "start" && parseAskId("apply:job_1") === null && parseAskId("show_me") === null);
    check("question: a typed reply names an option by its words, its number or the one it begins; else none", matchOption(["Yes", "No"], " yes ") === "Yes" && matchOption(["Yes", "No"], "2") === "No" && matchOption(["Yes, I am authorized", "No"], "yes") === "Yes, I am authorized" && matchOption(["Yes", "No"], "maybe") === null && matchOption(["Yes", "No"], "9") === null && matchOption(["Option A", "Option B"], "option") === null);
    check("question: a code is 4-10 letters and digits with a digit, spaces and dashes ignored; words are not codes", readCode("12AB 34CD") === "12AB34CD" && readCode("4821-77") === "482177" && readCode("thanks") === null && readCode("I did not get one") === null && readCode("12") === null);
    check("question: pendingQuestions read through the schema; an entry that does not fit is dropped", pendingFrom([{ key: "a", label: "A", type: "text", required: true }, { label: "no key" }, null]).map((p) => p.key).join() === "a" && pendingFrom("nope").length === 0);

    // the ask mode, against a world of stubs
    type App = { id: string; company: string; title: string; questions: AskQuestion[]; status: string; waitingSince: number };
    function askWorld(open: CardJob[] = []) {
      const apps = new Map<string, App>();
      const saves: Array<{ applicationId: string; key: string; answer?: string; last: boolean; releaseKeys: string[] }> = [];
      let failSave = false;
      const info = (a: App): AskInfo => ({ applicationId: a.id, company: a.company, title: a.title, questions: a.questions, link: LINK(a.id) });
      const asks: AskDeps = {
        load: async (_user, id) => {
          const a = apps.get(id);
          return a && a.status === "needs_input" ? info(a) : null;
        },
        next: async (_user, except) => {
          const waiting = [...apps.values()].filter((a) => a.status === "needs_input" && !except.includes(a.id)).sort((x, y) => x.waitingSince - y.waitingSince);
          return waiting[0] ? info(waiting[0]) : null;
        },
        save: async (input) => {
          if (failSave) return "failed";
          const a = apps.get(input.applicationId);
          if (!a || a.status !== "needs_input") return "not_waiting";
          saves.push({ applicationId: input.applicationId, key: input.key, answer: input.answer, last: input.last, releaseKeys: input.releaseKeys });
          if (input.last) a.status = "queued";
          return "ok";
        },
        isSensitive: (key) => ["current_ctc", "expected_ctc", "salary_expectation", "notice_period", "work_authorization", "needs_sponsorship", "willing_to_relocate"].includes(key),
      };
      const clock = { now: new Date("2026-12-03T06:00:00Z") };
      const deps: ConversationDeps = {
        now: () => clock.now,
        loadView: async () => ({ jobs: open, total: open.length, released: open.length, more: false }),
        releaseMore: async () => null,
        apply: async () => ({ ok: true, applicationId: "app_new" }),
        skip: async () => "ok",
        describeJob: async (id) => ({ id, title: `Role ${id}`, company: `Co ${id}` }),
        jobUrl: (found) => `https://app.example.test/j/${found.id}`,
        asks,
      };
      const add = (id: string, questions: AskQuestion[], waitingSince = 0, company = `Co ${id}`) => apps.set(id, { id, company, title: `Role ${id}`, questions, status: "needs_input", waitingSince });
      let state: ConversationState | null = null;
      return {
        apps,
        saves,
        add,
        clock,
        failSave: (value: boolean) => void (failSave = value),
        info: (id: string) => info(apps.get(id)!),
        get state() {
          return state;
        },
        set state(value: ConversationState | null) {
          state = value;
        },
        async say(kind: string, text?: string, payload?: string): Promise<Turn> {
          const turn = await converse({ userId: "alice", morningAt: "08:30", state, message: { kind, text, payload } }, deps);
          state = turn.state;
          return turn;
        },
      };
    }
    const cardJob = (id: string): CardJob => ({ id, title: `Role ${id}`, company: `Co ${id}`, location: "Pune", requiredYears: 3, tier: "good", reason: "Fits." });
    const texts = (turn: Turn) => turn.replies.map((r) => r.text);

    {
      // 3 options as buttons, from a deck in progress: the deck is parked, the tap answers, the run resumes, the deck comes back.
      const w = askWorld([cardJob("j1"), cardJob("j2")]);
      w.add("app_a", [q("needs_sponsorship", { type: "radio", options: ["Yes", "No", "Not sure"] })]);
      const deck: ConversationState = { mode: "deck", deck: { jobIds: ["j1", "j2"], at: 1, shownAt: w.clock.now.toISOString() }, updatedAt: w.clock.now.toISOString() };
      const opened = openAsk(w.info("app_a"), deck, w.clock.now);
      check("ask: entering sends the first question and parks the deck in progress, its place kept", opened.reply.buttons?.length === 3 && opened.state?.mode === "ask" && opened.state.ask?.applicationId === "app_a" && opened.state.ask.kind === "answers" && opened.state.deck?.at === 1 && opened.state.deck.jobIds.join() === "j1,j2");
      w.state = opened.state;
      const tapped = await w.say("button", "No", "opt:app_a:1");
      check("ask: a tapped option is saved as the answer (the option's words), and it was the last, so the run resumes", w.saves.length === 1 && w.saves[0].answer === "No" && w.saves[0].key === "needs_sponsorship" && w.saves[0].last && w.saves[0].releaseKeys.join() === "needs_sponsorship" && w.apps.get("app_a")?.status === "queued");
      check("ask: a sensitive answer is acknowledged with 'Saved.' and never echoed", texts(tapped)[0] === "Saved." && texts(tapped).every((t) => !/\bNo\b/.test(t)));
      check("ask: the last answer says the agent carries on, then the parked deck comes back on the same card", texts(tapped)[1] === copy.carryOn(plain("Co app_a")) && texts(tapped)[2] === copy.backToJobs() && texts(tapped)[3]?.startsWith("*Co j2*") === true && tapped.replies[3].footer === "2 of 2" && w.state?.mode === "deck" && w.state.deck?.at === 1);
      check("ask: the answer is recorded for the funnel once, under the application", tapped.funnel.length === 1 && tapped.funnel[0].step === "whatsapp_answer" && tapped.funnel[0].jobId === "ask:app_a" && tapped.funnel[0].detail === "answers");
    }

    {
      // 7 options as a list; a list reply answers; a typed option name answers too; a reply that fits no option, twice, goes to the app.
      const w = askWorld();
      w.add("app_l", [q("office", { type: "select", options: sevenOptions }), q("shift", { type: "radio", options: ["Day", "Night"] })]);
      const opened = openAsk(w.info("app_l"), null, w.clock.now);
      w.state = opened.state;
      check("ask: 7 options go out as a list reply with the question's place", opened.reply.list?.rows.length === 7 && opened.reply.footer === "Question 1 of 2" && opened.reply.applicationId === "app_l");
      const listed = await w.say("list", "Pune", "opt:app_l:5");
      check("ask: a list reply is saved, not last, so the application still waits and the next question follows", w.saves.at(-1)?.answer === "Pune" && w.saves.at(-1)?.last === false && w.apps.get("app_l")?.status === "needs_input" && texts(listed)[0] === "Got it: Pune." && listed.replies[1].buttons?.map((b) => b.title).join() === "Day,Night" && w.state?.ask?.index === 1 && w.state.ask.answered?.join() === "office");
      const wrong = await w.say("text", "evenings please");
      check("ask: a reply that is not an option gets 'Pick one of these.' and the question again, nothing saved", texts(wrong)[0] === copy.pickOne() && wrong.replies[1].buttons?.length === 2 && w.saves.length === 1 && w.state?.ask?.misses === 1);
      const wrongAgain = await w.say("text", "whenever");
      check("ask: the second miss points to the app and leaves the ask; the application still waits there", texts(wrongAgain).join("|") === copy.missToApp(LINK("app_l")) && w.state?.mode === "idle" && w.apps.get("app_l")?.status === "needs_input" && w.saves.length === 1);
      w.state = openAsk(w.info("app_l"), null, w.clock.now).state;
      await w.say("text", "6");
      const typed = await w.say("text", "night");
      check("ask: an option typed by its number or its words answers too; the last one releases on every answered key", w.saves.at(-2)?.answer === "Pune" && w.saves.at(-1)?.answer === "Night" && w.saves.at(-1)?.last === true && w.saves.at(-1)?.releaseKeys.join() === "office,shift" && texts(typed).at(-1) === copy.carryOn(plain("Co app_l")) && w.state?.mode === "idle");
    }

    {
      // free text, a sensitive free-text answer, a code, a wrong code twice
      const w = askWorld();
      w.add("app_t", [q("why_us", { type: "textarea" }), q("expected_ctc", { label: "Expected CTC?" })]);
      w.state = openAsk(w.info("app_t"), null, w.clock.now).state;
      const first = await w.say("text", "I like what you build.");
      check("ask: free text is saved as typed, acknowledged without echo, and the next question follows", w.saves[0].answer === "I like what you build." && texts(first)[0] === copy.gotIt() && !texts(first).join().includes("I like what") && texts(first)[1].includes("Expected CTC?"));
      const pay = await w.say("text", "25 LPA");
      check("ask: a pay answer is 'Saved.', never echoed back in any reply", w.saves[1].answer === "25 LPA" && texts(pay)[0] === "Saved." && texts(pay).every((t) => !t.includes("25")));
      const tooLong = askWorld();
      tooLong.add("app_x", [q("essay", { type: "textarea" })]);
      tooLong.state = openAsk(tooLong.info("app_x"), null, tooLong.clock.now).state;
      const longReply = await tooLong.say("text", "x".repeat(2001));
      check("ask: free text over 2000 characters is refused once, nothing saved", texts(longReply).join() === copy.tooLong() && tooLong.saves.length === 0 && tooLong.state?.ask?.misses === 1);

      const c = askWorld();
      c.add("app_c", [q(CODE_KEY, { label: "Enter the code" })], 0, "Rubrik");
      const opened = openAsk(c.info("app_c"), null, c.clock.now);
      c.state = opened.state;
      check("ask: an emailed code enters ask with kind code and the code prompt", c.state?.ask?.kind === "code" && opened.reply.text === copy.codeAsk("Rubrik"));
      const bad = await c.say("text", "I can't find it");
      check("ask: a reply that is not a code gets the hint once (the TDD's words), nothing saved", texts(bad).join() === "That doesn't look like the code; it's in the email from Rubrik." && c.saves.length === 0 && c.state?.mode === "ask" && c.state.ask?.misses === 1);
      const badAgain = await c.say("text", "where is it");
      check("ask: a second wrong code points to the app and leaves the ask", texts(badAgain).join() === copy.missToApp(LINK("app_c")) && c.state?.mode === "idle" && c.saves.length === 0);
      c.state = openAsk(c.info("app_c"), null, c.clock.now).state;
      const good = await c.say("text", "4K7Q 2M9X");
      check("ask: a code is handed over (spaces out) as the last answer, and never echoed", c.saves[0]?.key === CODE_KEY && c.saves[0].answer === "4K7Q2M9X" && c.saves[0].last && texts(good).join() === copy.codeTaken("Rubrik") && !texts(good).join().includes("4K7Q") && good.funnel[0]?.detail === "code");
      const skipCode = askWorld();
      skipCode.add("app_s", [q(CODE_KEY)]);
      skipCode.state = openAsk(skipCode.info("app_s"), null, skipCode.clock.now).state;
      check("ask: a code cannot be skipped", texts(await skipCode.say("text", "skip")).join() === copy.skipRequired(LINK("app_s")) && skipCode.state?.mode === "ask");
    }

    {
      // skip on an optional and on a required question
      const w = askWorld();
      w.add("app_k", [q("portfolio", { required: false }), q("notice_period", { label: "Notice period?" })]);
      w.state = openAsk(w.info("app_k"), null, w.clock.now).state;
      const skipped = await w.say("text", "I don't know");
      check("ask: skip on an optional question leaves it empty (nothing saved for it) and moves on", w.saves.length === 1 && w.saves[0].answer === undefined && w.saves[0].last === false && texts(skipped)[0] === copy.skipped() && w.state?.ask?.index === 1 && (w.state.ask.answered ?? []).length === 0);
      const required = await w.say("text", "skip");
      check("ask: skip on a required question points to the app and keeps the question on screen", texts(required).join() === copy.skipRequired(LINK("app_k")) && w.state?.mode === "ask" && w.state.ask?.index === 1 && w.saves.length === 1);
      const tappedSkip = askWorld();
      tappedSkip.add("app_ts", [q("pronouns", { type: "radio", options: ["She", "He"], required: false })]);
      tappedSkip.state = openAsk(tappedSkip.info("app_ts"), null, tappedSkip.clock.now).state;
      const last = await tappedSkip.say("button", "Skip", "qskip:app_ts");
      check("ask: a tapped Skip on the last (optional) question still resumes the run, with nothing to release", tappedSkip.saves[0].answer === undefined && tappedSkip.saves[0].last && tappedSkip.saves[0].releaseKeys.length === 0 && last.funnel.length === 0 && tappedSkip.state?.mode === "idle");
    }

    {
      // finished in the app meanwhile; two asks queued oldest first; the template's tap; a deck tap; later; a failed save
      const w = askWorld();
      w.add("app_1", [q("why_us")], 1);
      w.state = openAsk(w.info("app_1"), null, w.clock.now).state;
      w.apps.get("app_1")!.status = "submitted";
      const gone = await w.say("text", "Because.");
      check("ask: an application finished in the app meanwhile gets 'Done in the app, thanks.' and the ask is cleared", texts(gone).join() === copy.doneInApp() && w.state?.mode === "idle" && w.saves.length === 0);

      const two = askWorld();
      two.add("app_old", [q("why_us")], 1);
      two.add("app_new", [q("city", { type: "radio", options: ["Pune", "Goa"] })], 2);
      two.add("app_newest", [q("years")], 3);
      two.state = openAsk(two.info("app_old"), null, two.clock.now).state;
      const done = await two.say("text", "Because.");
      check("ask: two asks at once: when one ends, the next oldest waiting application's question is sent and becomes the ask", texts(done)[1] === copy.carryOn(plain("Co app_old")) && done.replies[2].buttons?.[0].id === "opt:app_new:0" && two.state?.ask?.applicationId === "app_new");

      const tap = askWorld([cardJob("j1")]);
      tap.add("app_tpl", [q("years", { label: "Years of Go?" })]);
      const started = await tap.say("button", "Answer here", askId.start("app_tpl"));
      check("ask: the template's 'Answer here' tap from idle sends the question and enters ask", texts(started)[0].includes("Years of Go?") && tap.state?.mode === "ask" && tap.state.ask?.applicationId === "app_tpl");
      const deckTap = await tap.say("button", "Apply", "apply:j1");
      check("ask: a tap on a parked job card restates the question, not counted as a miss, nothing applied", texts(deckTap)[0].includes("Years of Go?") && tap.state?.ask?.misses === 0 && tap.saves.length === 0);
      tap.failSave(true);
      const failed = await tap.say("text", "4");
      check("ask: an answer that could not be saved says so with the app link and keeps the question", texts(failed).join() === copy.notSaved(LINK("app_tpl")) && tap.state?.mode === "ask" && tap.state.ask?.index === 0);
      tap.failSave(false);
      const later = await tap.say("text", "later");
      check("ask: 'later' leaves the question waiting in the app and leaves the ask", texts(later).join() === copy.later(LINK("app_tpl")) && tap.state?.mode === "idle" && tap.apps.get("app_tpl")?.status === "needs_input");
      const goneTap = await tap.say("button", "Answer here", askId.start("app_missing"));
      check("ask: a template tapped after the application was answered in the app gets 'Done in the app, thanks.'", texts(goneTap).join() === copy.doneInApp());
      const changed = askWorld();
      changed.add("app_ch", [q("a1"), q("a2")]);
      changed.state = openAsk(changed.info("app_ch"), null, changed.clock.now).state;
      changed.apps.get("app_ch")!.questions = [q("b1", { label: "New question" })];
      const fresh = await changed.say("text", "an answer");
      check("ask: when the application asks something else now, the new question is asked afresh and nothing is saved", texts(fresh)[0].includes("New question") && changed.state?.ask?.keys.join() === "b1" && changed.saves.length === 0);
      const noAsks = await converse({ userId: "alice", morningAt: "08:30", state: { mode: "ask", ask: { applicationId: "x", kind: "answers", index: 0, keys: ["k"] }, updatedAt: new Date().toISOString() }, message: { kind: "text", text: "jobs" } }, { ...({} as ConversationDeps), now: () => new Date(), loadView: async () => null, releaseMore: async () => null, apply: async () => ({ ok: false, reason: "not_found" }), skip: async () => "not_found", describeJob: async () => null, jobUrl: () => "" });
      check("ask: without the ask deps (Y3's binding) an ask in the state reads as idle", texts(noAsks).join() === copy.noSet());
    }

    // the outbox: questions and results (whatsapp-send)
    {
      type Sent = { kind: string; text?: string; name?: string; params?: string[]; payloads?: string[]; applicationId?: string | null };
      function outboxWorld(over: { lastInboundAt?: Date | null; optedOut?: boolean; state?: ConversationState | null } = {}) {
        const memory = memoryStore();
        const now = new Date("2026-12-03T10:00:00Z");
        memory.links.set("alice", { userId: "alice", phone: "+919876543210", linkedAt: new Date("2026-11-20T00:00:00Z"), optedOutAt: over.optedOut ? new Date("2026-12-01T00:00:00Z") : null, pausedUntil: null, timezone: "Asia/Kolkata", morningAt: "08:30", dropsPerDay: 2, lastInboundAt: over.lastInboundAt === undefined ? new Date("2026-12-03T09:00:00Z") : over.lastInboundAt, lastOutboundAt: null, ignored: 0, state: over.state ?? null, plan: null });
        const sent: Sent[] = [];
        const fail = { free: null as null | "window_closed" | "other", template: null as null | "other" };
        const freeForm = (kind: string) => async (target: { applicationId?: string | null }, text: string) => {
          if (fail.free) throw new WhatsAppSendError(fail.free, fail.free === "window_closed" ? "131047" : "131000");
          return (sent.push({ kind, text, applicationId: target.applicationId }), "w");
        };
        const waiting = new Map<string, AskInfo>();
        const results = new Map<string, ResultFacts>();
        const deps = {
          store: memory.store,
          client: {
            sendText: freeForm("text"),
            sendButtons: freeForm("buttons"),
            sendList: freeForm("list"),
            sendTemplate: async (_target: unknown, name: string, params: string[], payloads: string[] = []) => {
              if (fail.template) throw new WhatsAppSendError("other", "132000");
              return (sent.push({ kind: "template", name, params, payloads }), "w");
            },
          },
          loadAsk: async (_user: string, id: string) => waiting.get(id) ?? null,
          loadResult: async (_user: string, id: string) => results.get(id) ?? null,
          now: () => now,
        };
        return { memory, sent, fail, waiting, results, deps, state: () => readState(memory.links.get("alice")?.state) };
      }
      const asking = (id: string, questions: AskQuestion[]): AskInfo => ({ applicationId: id, company: "Ledgerly", title: "Backend Engineer", questions, link: LINK(id) });

      const o1 = outboxWorld({ state: { mode: "deck", deck: { jobIds: ["j1"], at: 0, shownAt: "2026-12-03T09:59:00Z" }, updatedAt: "2026-12-03T09:59:00Z" } });
      o1.waiting.set("app_1", asking("app_1", [q("needs_sponsorship", { type: "radio", options: ["Yes", "No"] })]));
      check("outbox: inside the window a question goes out as buttons and the chat enters ask, the deck parked", (await deliver("alice", { type: "question", applicationId: "app_1" }, o1.deps)) === "asked" && o1.sent.length === 1 && o1.sent[0].kind === "buttons" && o1.sent[0].applicationId === "app_1" && o1.state()?.mode === "ask" && o1.state()?.deck?.jobIds.join() === "j1");
      o1.waiting.set("app_2", asking("app_2", [q("why_us")]));
      check("outbox: a second application's question waits while the first is on screen (two asks queued)", (await deliver("alice", { type: "question", applicationId: "app_2" }, o1.deps)) === "queued" && o1.sent.length === 1 && o1.state()?.ask?.applicationId === "app_1");

      const o2 = outboxWorld({ lastInboundAt: new Date("2026-12-02T09:00:00Z") });
      o2.waiting.set("app_1", asking("app_1", [q("why_us")]));
      check("outbox: a window closed for 25 hours sends the needs-you template (company, role, the Answer here payload), not the question", (await deliver("alice", { type: "question", applicationId: "app_1" }, o2.deps)) === "template" && o2.sent.length === 1 && o2.sent[0].name === NEEDS_YOU_TEMPLATE && o2.sent[0].name === "swipeapply_needs_you" && o2.sent[0].params?.join() === "Ledgerly,Backend Engineer" && o2.sent[0].payloads?.join() === "ask:app_1" && o2.state() === null);

      const o3 = outboxWorld();
      o3.waiting.set("app_1", asking("app_1", [q("why_us")]));
      o3.fail.free = "window_closed";
      check("outbox: Meta's 131047 on the free-form question sends the template once and does not throw (no retry)", (await deliver("alice", { type: "question", applicationId: "app_1" }, o3.deps)) === "template" && o3.sent.length === 1 && o3.sent[0].name === "swipeapply_needs_you" && o3.state() === null);
      o3.fail.template = "other";
      check("outbox: and a template that fails after it is reported, not retried", (await deliver("alice", { type: "question", applicationId: "app_1" }, o3.deps)) === "template_failed" && o3.sent.length === 1);
      const o4 = outboxWorld();
      o4.waiting.set("app_1", asking("app_1", [q("why_us")]));
      o4.fail.free = "other";
      let threw = false;
      try {
        await deliver("alice", { type: "question", applicationId: "app_1" }, o4.deps);
      } catch (error) {
        threw = error instanceof WhatsAppSendError && error.kind === "other";
      }
      check("outbox: any other send error is thrown, so the queue retries it (3 times, with backoff)", threw && o4.sent.length === 0);

      const o5 = outboxWorld();
      o5.waiting.set("app_f", asking("app_f", [q("resume_file", { type: "file" })]));
      check("outbox: a first question the chat cannot ask (a file) says so plainly and enters no ask", (await deliver("alice", { type: "question", applicationId: "app_f" }, o5.deps)) === "to_app" && (o5.sent[0]?.text ?? "").startsWith("*Ledgerly*'s form wants a file uploaded") && !(o5.sent[0]?.text ?? "").includes("http") && o5.state() === null, o5.sent[0]?.text);
      check("outbox: nothing for an application no longer waiting, or a user who stopped", (await deliver("alice", { type: "question", applicationId: "app_gone" }, o5.deps)) === "not_waiting" && (await deliver("alice", { type: "question", applicationId: "app_f" }, outboxWorld({ optedOut: true }).deps)) === "no_link");

      const facts = (status: string, error: string | null = null, withPerson = false): ResultFacts => ({ status, error, company: "Ledgerly", title: "Backend Engineer", withPerson, link: LINK("app_r") });
      check("result: submitted is 'Sent: <role> at <company>.' with the application link", resultText(facts("submitted")) === `Sent: Backend Engineer at Ledgerly.\n${LINK("app_r")}`);
      check("result: failed is 'Didn't go through' with the reason in the app's own words", resultText(facts("failed", "The job is no longer open")) === `Didn't go through: Backend Engineer at Ledgerly. This job is closed. The company has taken the posting down. Skip it.\n${LINK("app_r")}` && resultText(facts("failed", "The job is no longer open"))!.includes(explainOutcome("failed", "The job is no longer open").headline));
      check("result: blocked and cancelled too, each in the app's words", resultText(facts("blocked", "max_per_company_per_week"))!.startsWith("Didn't go through: Backend Engineer at Ledgerly. Enough applications to this company. Your agent has applied here several times this week.") && resultText(facts("cancelled"))!.startsWith("Didn't go through: Backend Engineer at Ledgerly. Cancelled. Retry if you still want to apply."));
      check("result: a handoff waiting for a person is 'Ready for you to press Submit on your laptop'", resultText(facts("queued", null, true)) === `Ready for you to press Submit on your laptop: ${LINK("app_r")}`);
      check("result: a run that goes on (queued for a retry, waiting on the user, may have been sent) says nothing", resultText(facts("queued")) === null && resultText(facts("needs_input")) === null && resultText(facts("pending_verification")) === null);
      const r1 = outboxWorld();
      r1.results.set("app_r", facts("submitted"));
      check("outbox: a result inside the window goes out as text, tied to the application", (await deliver("alice", { type: "result", applicationId: "app_r" }, r1.deps)) === "sent" && r1.sent[0].kind === "text" && r1.sent[0].text?.startsWith("Sent: ") === true && r1.sent[0].applicationId === "app_r");
      const r2 = outboxWorld({ lastInboundAt: new Date("2026-12-02T09:00:00Z") });
      r2.results.set("app_r", facts("failed", "worker stopped"));
      check("outbox: a result outside the window is never a template: it waits for the morning", (await deliver("alice", { type: "result", applicationId: "app_r" }, r2.deps)) === "waits" && r2.sent.length === 0);
      const r3 = outboxWorld();
      r3.results.set("app_r", facts("submitted"));
      r3.fail.free = "window_closed";
      check("outbox: a result Meta refuses with 131047 waits too, no template, no retry", (await deliver("alice", { type: "result", applicationId: "app_r" }, r3.deps)) === "waits" && r3.sent.length === 0);
      r3.results.set("app_q", facts("queued"));
      check("outbox: a run that goes on sends nothing", (await deliver("alice", { type: "result", applicationId: "app_q" }, r3.deps)) === "nothing");
      const failedRows = memoryStore();
      await failedRows.store.recordFailedSend({ userId: "alice", kind: "result", applicationId: "app_r", error: "other:131000" });
      const row = [...failedRows.messages.values()][0];
      check("outbox: a send that failed for good is a failed outbound row with the code only", row?.status === "failed" && row.error === "other:131000" && row.direction === "out" && row.applicationId === "app_r");
    }

    // the morning digest's Yesterday line: free-form only (the template keeps its two approved variables)
    {
      const memory = memoryStore();
      const base = { userId: "alice", phone: "+919876543210", linkedAt: new Date("2026-11-20T00:00:00Z"), optedOutAt: null, pausedUntil: null, timezone: "Asia/Kolkata", morningAt: "08:30", dropsPerDay: 2, lastOutboundAt: null, ignored: 0, state: null, plan: null };
      memory.links.set("alice", { ...base, lastInboundAt: new Date("2026-12-03T02:00:00Z") });
      const free: string[] = [];
      const templates: string[][] = [];
      const deps = (counts: { sent: number; needsYou: number }) => ({
        store: memory.store,
        client: {
          sendTemplate: async (_t: unknown, _name: string, params: string[]) => (templates.push(params), "w"),
          sendButtons: async (_t: unknown, text: string) => (free.push(text), "w"),
        },
        loadView: async () => ({ jobs: [cardJob("a"), cardJob("b")], total: 12, released: 4, more: true }),
        yesterday: async () => counts,
        track: async () => undefined,
        now: () => new Date("2026-12-03T03:05:00Z"),
      });
      await runNudge(deps({ sent: 2, needsYou: 1 }));
      check("digest: the free-form morning adds 'Yesterday: 2 sent, 1 needs you.'", free[0] === "Good morning. 12 jobs fit you today, 2 ready now.\nYesterday: 2 sent, 1 needs you.", free[0]);
      memory.links.set("alice", { ...base, lastInboundAt: new Date("2026-12-01T02:00:00Z") });
      await runNudge(deps({ sent: 2, needsYou: 1 }));
      check("digest: the template keeps its two variables and no Yesterday line", templates.length === 1 && templates[0].join() === "12,2");
      memory.links.set("alice", { ...base, lastInboundAt: new Date("2026-12-04T02:00:00Z") });
      await runNudge({ ...deps({ sent: 0, needsYou: 0 }), now: () => new Date("2026-12-04T03:05:00Z") });
      check("digest: nothing to count adds no line", free[1] === "Good morning. 12 jobs fit you today, 2 ready now." && copy.yesterday(3, 2) === "Yesterday: 3 sent, 2 need you.");
    }

    // the Graph body of a list question with its footer
    {
      const memory = memoryStore();
      const bodies: Array<Record<string, unknown>> = [];
      const stub = (async (_url: string | URL | Request, init?: RequestInit) => (bodies.push(JSON.parse(String(init?.body))), new Response(JSON.stringify({ messages: [{ id: `wamid.L${bodies.length}` }] }), { status: 200 }))) as typeof fetch;
      const client = createClient({ store: memory.store, fetchImpl: stub });
      const list = question(q("office", { type: "select", options: sevenOptions }), ctx(2, 1));
      if (list.kind === "list") await client.sendList({ to: "+919876543210", userId: "alice", applicationId: "app_q" }, list.text, list.label, list.rows, list.footer);
      const interactive = bodies[0]?.interactive as { type: string; footer?: { text: string }; action: { button: string; sections: Array<{ rows: Array<{ id: string }> }> } } | undefined;
      check("client: a list question goes out as an interactive list with its footer, and its row is tied to the application", interactive?.type === "list" && interactive.footer?.text === "Question 2 of 2" && interactive.action.button === "Choose" && interactive.action.sections[0].rows.length === 7 && memory.messages.get("wamid.L1")?.applicationId === "app_q" && memory.messages.get("wamid.L1")?.kind === "list");
    }
  }

  await y5Checks();
  await y6Checks();
  await y13Checks();
  await y5DatabaseChecks();

  console.log(failed === 0 ? `whatsapp-test PASS (${total} checks)` : `whatsapp-test FAIL (${failed} of ${total} checks)`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.log(`whatsapp-test FAIL (threw: ${error instanceof Error ? error.message : String(error)})`);
  process.exit(1);
});
