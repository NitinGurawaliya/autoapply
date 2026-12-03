// Phase Y, Y2 (docs/whatsapp/TASKS.md#y2): receive, send, link. Offline: no database, no network, no Meta credentials.
// The webhook signature, the parsing of recorded payloads, the duplicate wamid, the link code (claimed once, expired,
// another user's, a test profile), the stranger reply and the Graph client against a stubbed fetch.
// npx tsx scripts/whatsapp-test.ts
process.env.WHATSAPP_ENABLED = "1";
process.env.WHATSAPP_APP_SECRET = "test-app-secret-not-real";
process.env.WHATSAPP_VERIFY_TOKEN = "test-verify-token-not-real";
process.env.WHATSAPP_NUMBER_E164 = "+15550001111";
process.env.WHATSAPP_TEST_NUMBERS = "+91 90000 00001, 919000000002";
process.env.WHATSAPP_ACCESS_TOKEN = "test-token-not-real";
process.env.WHATSAPP_PHONE_NUMBER_ID = "100200300";
process.env.APP_URL = "https://app.example.test";

import { createClient, classifyError, WhatsAppSendError } from "../src/modules/whatsapp/client";
import { copy, MORNING_TEMPLATE } from "../src/modules/whatsapp/copy";
import { explainOutcome } from "../src/lib/explain";
import { FUNNEL_STEPS, WHATSAPP_STEPS } from "../src/lib/funnel";
import { handleInbound } from "../src/modules/whatsapp/inbound";
import { claimLink, createLinkCode, makeCode, parseJoin, unlink } from "../src/modules/whatsapp/link";
import { jobCard, parseButtonId, plain, type CardJob } from "../src/modules/whatsapp/cards";
import { handleLinkedMessage } from "../src/modules/whatsapp/chat";
import { converse, DECK_IDLE_MS, type ApplyOutcome, type ConversationDeps, type Turn, type View } from "../src/modules/whatsapp/conversation";
import { runNudge } from "../src/modules/whatsapp/nudge";
import { changeSettings, drawPlan, due, localDay, planFor, zonedInstant } from "../src/modules/whatsapp/schedule";
import { maskPhone, normalizePhone, phoneKey, readPlan, readState, whatsappEnabled, type ConversationState, type DayPlan } from "../src/modules/whatsapp/state";
import type { CodeRow, LinkRow, MessageRow, Store } from "../src/modules/whatsapp/store";
import { parseEvents, processWebhook, sign, verifyChallenge, verifySignature, type InboundJob } from "../src/modules/whatsapp/webhook";

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = "") {
  total += 1;
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}

/** The Store in memory, with the same one-step rules the SQL has (a unique wamid, a code spent once). */
function memoryStore() {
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
      messages.set(row.wamid, { ...row, createdAt: new Date() });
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
      links.set(userId, { userId, phone, linkedAt: now, optedOutAt: null, pausedUntil: null, timezone: "Asia/Kolkata", morningAt: "08:30", dropsPerDay: 2, lastInboundAt: now, lastOutboundAt: null, state: null, plan: null });
    },
    async deleteLink(userId) {
      links.delete(userId);
    },
    async touchInbound(userId, now) {
      const link = links.get(userId);
      if (link) link.lastInboundAt = now;
    },
    async touchOutbound(userId, now) {
      const link = links.get(userId);
      if (link) link.lastOutboundAt = now;
    },
  };
  return { store, messages, codes, links, addUser: (id: string, isTest = false) => (users.add(id), isTest && testUsers.add(id)) };
}

/** A recorded text message as Meta sends it. */
const metaBody = (value: Record<string, unknown>) => ({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550001111", phone_number_id: "100200300" }, ...value } }] }] });
const textPayload = (id: string, from: string, body: string) => metaBody({ contacts: [{ profile: { name: "A" }, wa_id: from }], messages: [{ from, id, timestamp: "1764576000", type: "text", text: { body } }] });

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
      check("deck: the last Apply says so, then the end of the set and back to idle", turn.replies.length === 2 && turn.replies[1].text === "That's today's set. Tomorrow at 08:30." && turn.replies[1].buttons === undefined && s.state?.mode === "idle" && s.state.deck === undefined);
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
      check("timeout: a tap on an old card's button is still about that job", w.calls.at(-1) === "skip:b" && old.replies[0].text === copy.endOfSet("08:30"));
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
      check("idle: a set that is all swiped says it is today's set, with the morning time", end.replies[0].text === "That's today's set. Tomorrow at 08:30.");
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
      check("inbound: a linked user's message goes to the conversation; one who stopped gets nothing", handed.join() === "alice");
    }

    // schedule.ts: the morning in the user's zone, drawn once a day
    {
      const base = { optedOutAt: null, pausedUntil: null, timezone: "Asia/Kolkata", morningAt: "08:30" };
      check("zone: 08:30 in Kolkata is 03:00 UTC", zonedInstant("2026-12-03", "08:30", "Asia/Kolkata").toISOString() === "2026-12-03T03:00:00.000Z");
      const dayOne = drawPlan(base, new Date("2026-12-03T01:00:00Z"))!;
      const dayTwo = drawPlan(base, new Date("2026-12-04T05:00:00Z"))!;
      check("plan: Kolkata, two different days, 08:30 local both times", dayOne.day === "2026-12-03" && dayOne.morning === "2026-12-03T03:00:00.000Z" && dayTwo.day === "2026-12-04" && dayTwo.morning === "2026-12-04T03:00:00.000Z" && !dayOne.sentMorning && dayOne.drops.length === 0);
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
        for (const row of rows) memory.links.set(row.id, { userId: row.id, phone: row.phone, linkedAt: new Date("2026-11-20T00:00:00Z"), optedOutAt: row.id === "bob" ? new Date("2026-11-25T00:00:00Z") : null, pausedUntil: row.id === "carol" ? new Date("2026-12-10T00:00:00Z") : null, timezone: "Asia/Kolkata", morningAt: "08:30", dropsPerDay: 2, lastInboundAt: over.lastInboundAt === undefined ? new Date("2026-12-01T00:00:00Z") : over.lastInboundAt, lastOutboundAt: null, state: null, plan: null });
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
      memory.links.set("alice", { userId: "alice", phone: "+919876543210", linkedAt: new Date(), optedOutAt: null, pausedUntil: null, timezone: "Asia/Kolkata", morningAt: "08:30", dropsPerDay: 2, lastInboundAt: null, lastOutboundAt: null, state: null, plan: { day: "2026-12-03", morning: "2026-12-03T03:00:00.000Z", drops: [], sentMorning: false, sentDrops: 0 } satisfies DayPlan });
      check("settings: a time that is not HH:mm, a zone that does not exist and an empty change are refused", (await changeSettings("alice", { morningAt: "25:00" }, memory.store)) === "invalid" && (await changeSettings("alice", { morningAt: "8:30" }, memory.store)) === "invalid" && (await changeSettings("alice", { timezone: "Mars/Base" }, memory.store)) === "invalid" && (await changeSettings("alice", {}, memory.store)) === "invalid" && memory.links.get("alice")?.morningAt === "08:30");
      check("settings: a user with no link gets no_link", (await changeSettings("ghost", { morningAt: "07:00" }, memory.store)) === "no_link");
      check("settings: a new time and zone are stored and today's unsent plan is dropped to be drawn again", (await changeSettings("alice", { morningAt: "07:00", timezone: "Europe/London" }, memory.store)) === "ok" && memory.links.get("alice")?.morningAt === "07:00" && memory.links.get("alice")?.timezone === "Europe/London" && memory.links.get("alice")?.plan === null);
      memory.links.get("alice")!.plan = { day: "2026-12-03", morning: "2026-12-03T03:00:00.000Z", drops: [], sentMorning: true, sentDrops: 0 };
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

    check("funnel: the two WhatsApp steps exist and are not in the share funnel's report", WHATSAPP_STEPS.join() === "whatsapp_digest,whatsapp_apply" && !(FUNNEL_STEPS as readonly string[]).includes("whatsapp_digest"));
  }

  console.log(failed === 0 ? `whatsapp-test PASS (${total} checks)` : `whatsapp-test FAIL (${failed} of ${total} checks)`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.log(`whatsapp-test FAIL (threw: ${error instanceof Error ? error.message : String(error)})`);
  process.exit(1);
});
