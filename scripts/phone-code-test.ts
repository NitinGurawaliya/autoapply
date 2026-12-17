// Y11 (docs/whatsapp-onboarding/TDD.md 4.5 S2, 4.7, 4.9): codes sent on WhatsApp and a session without Google.
// 1) Offline, a memory store and a stub sender: a code is stored only as a hash, works once, dies after 5 wrong tries,
// expires at 10 minutes, a new one closes the old; the limits per number and per address; a country outside the list is
// refused; the answer is the same for a known and an unknown number; a number not on WhatsApp and a template that can't
// go are told apart; the chat sign-in link works once, for 15 minutes, for its own user; a verified number finds its user
// or makes a phone_web one. 2) Against the database: the session row and the Auth.js cookie name over HTTP and HTTPS.
// npx tsx scripts/phone-code-test.ts
import { db } from "../src/lib/db";
import { createSession, sessionCookieName } from "../src/lib/phone-session";
import { asksForApp, handleLinkedMessage, type ChatDeps } from "../src/modules/whatsapp/chat";
import { WhatsAppSendError } from "../src/modules/whatsapp/client";
import { changeNumberWithCode, issueChatLink, issueCode, spendChatLink, userForPhone, verifyCode, type PhoneCodeDeps, type PhoneCodeRow, type PhoneCodeStore } from "../src/modules/whatsapp/phone-code";
import { changeNumber } from "../src/modules/whatsapp/identity";
import { prismaChangeNumberDeps } from "../src/modules/whatsapp/store";
import { deleteAccount } from "../src/modules/account";
import { phoneKey } from "../src/modules/whatsapp/state";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

function memoryStore(): PhoneCodeStore & { rows: PhoneCodeRow[] } {
  const rows: PhoneCodeRow[] = [];
  let seq = 0;
  return {
    rows,
    async insert(row) {
      seq += 1;
      rows.push({ ...row, id: `c${seq}`, attempts: 0, usedAt: null, createdAt: new Date(row.expiresAt.getTime() - 1) });
    },
    async closeOpen(key, purpose, now) {
      for (const row of rows) if (row.phoneKey === key && row.purpose === purpose && !row.usedAt) row.usedAt = now;
    },
    async newestOpen(key, purpose) {
      return [...rows].reverse().find((row) => row.phoneKey === key && row.purpose === purpose && !row.usedAt) ?? null;
    },
    async bumpAttempts(id) {
      const row = rows.find((item) => item.id === id)!;
      row.attempts += 1;
      return row.attempts;
    },
    async spend(id, now) {
      const row = rows.find((item) => item.id === id && !item.usedAt);
      if (!row) return false;
      row.usedAt = now;
      return true;
    },
    async findByHash(hash, purpose) {
      return rows.find((row) => row.codeHash === hash && row.purpose === purpose) ?? null;
    },
  };
}

function harness(over: Partial<PhoneCodeDeps> = {}) {
  const store = memoryStore();
  const sent: Array<{ phone: string; code: string }> = [];
  const counts = new Map<string, number[]>();
  let clock = new Date("2026-12-06T10:00:00Z").getTime();
  let next = 100000;
  const deps: PhoneCodeDeps = {
    store,
    secret: "test-secret",
    rules: { per15min: 3, perDay: 6, perIpPerHour: 20, attempts: 5, countries: ["91"] },
    send: async (phone, code) => {
      sent.push({ phone, code });
    },
    allow: async (key, max, windowSeconds) => {
      const now = clock;
      const list = (counts.get(key) ?? []).filter((at) => at > now - windowSeconds * 1000);
      if (list.length >= max) return { ok: false, retryAfterSeconds: Math.ceil((list[0] + windowSeconds * 1000 - now) / 1000) };
      list.push(now);
      counts.set(key, list);
      return { ok: true, retryAfterSeconds: 0 };
    },
    now: () => new Date(clock),
    randomCode: () => String((next += 1)),
    ...over,
  };
  return { deps, store, sent, tick: (ms: number) => (clock += ms) };
}

const PHONE = "+919876500001";

async function offline() {
  // A code, stored as a hash, used once.
  {
    const { deps, store, sent } = harness();
    const issued = await issueCode("signin", "+91 98765 00001", {}, deps);
    check("a code is sent on WhatsApp to the normalised number", issued.ok && sent.length === 1 && sent[0].phone === PHONE && /^\d{6}$/.test(sent[0].code), JSON.stringify(issued));
    const row = store.rows[0];
    check("only a hash is stored, keyed by the number's HMAC, never the number or the code", row.phoneKey === phoneKey(PHONE) && row.codeHash !== sent[0].code && !row.codeHash.includes(sent[0].code) && !JSON.stringify(store.rows).includes("9876500001"));
    check("it lasts 10 minutes", row.expiresAt.getTime() - deps.now!().getTime() === 10 * 60_000);
    const ok = await verifyCode("signin", PHONE, sent[0].code, deps);
    check("the right code verifies", ok.ok && ok.phone === PHONE, JSON.stringify(ok));
    const again = await verifyCode("signin", PHONE, sent[0].code, deps);
    check("a code works once", !again.ok && again.error === "expired", JSON.stringify(again));
    const before = process.env.WHATSAPP_NUMBER_E164;
    process.env.WHATSAPP_NUMBER_E164 = "+91 98765 00009";
    const own = await issueCode("signin", "9198765 00009", {}, deps);
    process.env.WHATSAPP_NUMBER_E164 = before ?? "";
    check("Wingman's own number is refused, and no code is sent to it", !own.ok && own.error === "invalid_number" && sent.length === 1, JSON.stringify(own));
    const other = await verifyCode("link", PHONE, sent[0].code, deps);
    check("a code for one purpose does not work for another", !other.ok);
  }
  // Wrong tries, expiry, a new code closes the old.
  {
    const { deps, sent, tick } = harness();
    await issueCode("signin", PHONE, {}, deps);
    const wrong = await verifyCode("signin", PHONE, "000000", deps);
    check("a wrong code says how many tries are left", !wrong.ok && wrong.error === "wrong" && wrong.triesLeft === 4, JSON.stringify(wrong));
    for (let index = 0; index < 4; index += 1) await verifyCode("signin", PHONE, "000000", deps);
    const dead = await verifyCode("signin", PHONE, sent[0].code, deps);
    check("after 5 wrong tries even the right code is dead", !dead.ok && dead.error === "dead", JSON.stringify(dead));
    tick(60_000);
    await issueCode("signin", PHONE, {}, deps);
    tick(10 * 60_000 + 1);
    const expired = await verifyCode("signin", PHONE, sent[1].code, deps);
    check("a code expires at 10 minutes", !expired.ok && expired.error === "expired", JSON.stringify(expired));
  }
  {
    const { deps, sent } = harness();
    await issueCode("signin", PHONE, {}, deps);
    await issueCode("signin", PHONE, {}, deps);
    const old = await verifyCode("signin", PHONE, sent[0].code, deps);
    const fresh = await verifyCode("signin", PHONE, sent[1].code, deps);
    check("a new code closes the old one", !old.ok && fresh.ok, JSON.stringify([old, fresh]));
  }
  // Limits.
  {
    const { deps, sent, tick } = harness();
    for (let index = 0; index < 3; index += 1) await issueCode("signin", PHONE, {}, deps);
    const fourth = await issueCode("signin", PHONE, {}, deps);
    check("3 codes per 15 minutes per number, then rate_limited with a wait", !fourth.ok && fourth.error === "rate_limited" && (fourth.retryAfterSeconds ?? 0) > 0 && sent.length === 3, JSON.stringify(fourth));
    tick(16 * 60_000);
    for (let index = 0; index < 3; index += 1) await issueCode("signin", PHONE, {}, deps);
    tick(16 * 60_000);
    const seventh = await issueCode("signin", PHONE, {}, deps);
    check("6 a day per number", !seventh.ok && seventh.error === "rate_limited" && sent.length === 6, `${sent.length}`);
  }
  {
    const { deps, sent } = harness();
    let refused = 0;
    for (let index = 0; index < 21; index += 1) {
      const result = await issueCode("signin", `+9198765${String(10000 + index)}`, { ip: "203.0.113.9" }, deps);
      if (!result.ok && result.error === "rate_limited") refused += 1;
    }
    check("20 an hour from one address", sent.length === 20 && refused === 1, `${sent.length} sent`);
  }
  // Country, configuration, sender errors, same answer for known and unknown.
  {
    const { deps, sent } = harness();
    const us = await issueCode("signin", "+14155550100", {}, deps);
    check("a country outside the list is refused before anything is sent", !us.ok && us.error === "country" && sent.length === 0);
    const bad = await issueCode("signin", "12", {}, deps);
    check("a number that is not a number is invalid_number", !bad.ok && bad.error === "invalid_number");
    const noSecret = await issueCode("signin", PHONE, {}, { ...deps, secret: undefined });
    check("without PHONE_CODE_SECRET nothing is sent (code_unavailable)", !noSecret.ok && noSecret.error === "code_unavailable" && sent.length === 0);
  }
  {
    const unreachable = harness({ send: async () => { throw new WhatsAppSendError("number_unreachable", "131026"); } });
    const result = await issueCode("signin", PHONE, {}, unreachable.deps);
    check("a number not on WhatsApp is not_on_whatsapp", !result.ok && result.error === "not_on_whatsapp", JSON.stringify(result));
    const notApproved = harness({ send: async () => { throw new WhatsAppSendError("other", "132001"); } });
    const other = await issueCode("signin", PHONE, {}, notApproved.deps);
    check("a template that can't go (not approved) is code_unavailable", !other.ok && other.error === "code_unavailable", JSON.stringify(other));
    check("a code that could not be sent can't be verified", (await verifyCode("signin", PHONE, "100001", notApproved.deps)).ok === false);
  }
  // The chat sign-in link.
  {
    const { deps, store, tick } = harness();
    const token = await issueChatLink("user-1", PHONE, deps);
    check("a chat link token is long and random, stored only as a hash", Boolean(token && token.length >= 40 && !JSON.stringify(store.rows).includes(token)));
    const first = await spendChatLink(token!, deps);
    const second = await spendChatLink(token!, deps);
    check("the chat link signs in its own user once", first.ok && first.userId === "user-1" && !second.ok && second.error === "used", JSON.stringify([first, second]));
    const late = await issueChatLink("user-2", PHONE, deps);
    tick(15 * 60_000 + 1);
    const expired = await spendChatLink(late!, deps);
    check("the chat link expires at 15 minutes", !expired.ok && expired.error === "expired");
    const unknown = await spendChatLink("not-a-token", deps);
    check("an unknown token is refused", !unknown.ok && unknown.error === "unknown");
  }
  // A verified number finds its user, or makes one.
  {
    const created: string[] = [];
    const deps = {
      findLinkByPhone: async (phone: string) => (phone === PHONE ? { userId: "known-user" } : null),
      createPhoneUser: async (input: { phone: string; source: string }) => {
        created.push(`${input.phone}:${input.source}`);
        return { ok: true as const, userId: "new-user" };
      },
    };
    const known = await userForPhone(PHONE, deps);
    const fresh = await userForPhone("+919876500002", deps);
    check("a linked number signs in its user", known?.userId === "known-user" && known.created === false);
    check("a new number makes a phone_web user (source phone_code)", fresh?.userId === "new-user" && fresh.created === true && created[0] === "+919876500002:phone_code", JSON.stringify(created));
  }
}

async function chat() {
  check("app, login, sign in and website ask for the web app; other text does not", ["app", "Login", "sign in.", " website "].every((text) => asksForApp({ wamid: "w", from: PHONE, kind: "text", text, timestamp: 0 })) && !asksForApp({ wamid: "w", from: PHONE, kind: "text", text: "my app crashed", timestamp: 0 }));
  const sent: string[] = [];
  let conversed = 0;
  const deps = {
    store: { saveState: async () => undefined, updateConsent: async () => undefined } as unknown as ChatDeps["store"],
    client: { sendText: async (_target: unknown, text: string) => { sent.push(text); return "wamid"; }, sendButtons: async () => "w", sendList: async () => "w", markRead: async () => undefined } as unknown as ChatDeps["client"],
    conversation: new Proxy({}, { get: () => { conversed += 1; return async () => null; } }) as unknown as ChatDeps["conversation"],
    track: async () => undefined,
    signInUrl: async () => "http://localhost:3000/sign-in?link=TOKEN",
  } satisfies ChatDeps;
  const link = { userId: "u1", phone: PHONE, linkedAt: new Date(), optedOutAt: null, pausedUntil: null, timezone: "Asia/Kolkata", morningAt: "08:30", dropsPerDay: 6, lastInboundAt: new Date(), lastOutboundAt: null, ignored: 0, state: null, plan: null };
  await handleLinkedMessage(link, { wamid: "w1", from: PHONE, kind: "text", text: "app", timestamp: 0 }, deps);
  check("app in the chat gets the one-time sign-in link and nothing else", sent.length === 1 && sent[0].includes("sign-in?link=TOKEN") && sent[0].includes("15 minutes") && conversed === 0, sent.join(" | "));
  const asking = { ...link, state: { mode: "ask", ask: { applicationId: "a1", kind: "answers", index: 0, keys: ["k"] }, updatedAt: new Date().toISOString() } };
  sent.length = 0;
  await handleLinkedMessage(asking, { wamid: "w2", from: PHONE, kind: "text", text: "app", timestamp: 0 }, deps).catch(() => undefined);
  check("while a question is open, app is the answer, not a sign-in request", !sent.some((text) => text.includes("sign-in?link=")));
}

async function database() {
  check("the cookie is authjs.session-token over HTTP", sessionCookieName(false) === "authjs.session-token");
  check("the cookie is __Secure-authjs.session-token over HTTPS", sessionCookieName(true) === "__Secure-authjs.session-token");
  const user = await db.user.create({ data: { email: `phone-code-test-${Date.now()}@wingman.local` } });
  try {
    const now = new Date();
    const session = await createSession(user.id, { secure: true, now });
    const row = await db.session.findUnique({ where: { sessionToken: session.value } });
    check("a Session row is made for the user, 30 days", row?.userId === user.id && Math.round((row.expires.getTime() - now.getTime()) / 86_400_000) === 30);
    check("the cookie is httpOnly, lax, path /, secure over HTTPS, with a long random token", session.name === "__Secure-authjs.session-token" && session.options.httpOnly && session.options.sameSite === "lax" && session.options.path === "/" && session.options.secure && session.value.length >= 40);
  } finally {
    await db.session.deleteMany({ where: { userId: user.id } });
    await db.user.delete({ where: { id: user.id } });
  }
}

/**
 * Y16 (TDD 4.5 S6): Change number. A code to the new number (purpose change, made for this user) moves the link; the old
 * number then finds no account; a new number another account holds is number_in_use; a wrong or expired code, or one made
 * for another user, changes nothing. Against the database with synthetic numbers; the users are removed at the end.
 */
async function changeNumberChecks() {
  const stamp = Date.now();
  const fake = () => `+1555${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
  const [oldPhone, newPhone, takenPhone] = [fake(), fake(), fake()];
  const a = await db.user.create({ data: { email: `change-a-${stamp}@wingman.local` } });
  const b = await db.user.create({ data: { email: `change-b-${stamp}@wingman.local` } });
  const c = await db.user.create({ data: { email: `change-c-${stamp}@wingman.local` } });
  try {
    const at = new Date("2026-12-05T10:00:00Z");
    await db.whatsAppLink.create({ data: { userId: a.id, phone: oldPhone, source: "phone_code", consentAt: at, lastInboundAt: at } });
    await db.whatsAppLink.create({ data: { userId: b.id, phone: takenPhone, source: "phone_code", consentAt: at } });
    const change = (userId: string, phone: string) => changeNumber(userId, phone, prismaChangeNumberDeps);
    const verified = (userId: string | null, phone = newPhone) => async () => ({ ok: true as const, phone, userId });

    const wrong = await changeNumberWithCode(a.id, newPhone, "000000", { verify: async () => ({ ok: false, error: "wrong", triesLeft: 4 }), change });
    const expired = await changeNumberWithCode(a.id, newPhone, "111111", { verify: async () => ({ ok: false, error: "expired" }), change });
    const others = await changeNumberWithCode(a.id, newPhone, "222222", { verify: verified(b.id), change });
    const still = await db.whatsAppLink.findUnique({ where: { userId: a.id } });
    check("a wrong code, an expired one, or one made for another user changes nothing", !wrong.ok && wrong.error === "wrong" && wrong.triesLeft === 4 && !expired.ok && expired.error === "expired" && !others.ok && others.error === "expired" && still?.phone === oldPhone);

    const taken = await changeNumberWithCode(a.id, takenPhone, "333333", { verify: verified(a.id, takenPhone), change });
    check("a new number another account holds is refused with number_in_use", !taken.ok && taken.error === "number_in_use" && (await db.whatsAppLink.findUnique({ where: { userId: a.id } }))?.phone === oldPhone);

    const noLink = await changeNumberWithCode(c.id, fake(), "444444", { verify: async () => ({ ok: true, phone: fake(), userId: c.id }), change });
    check("a user with no number can't change it (they add one)", !noLink.ok && noLink.error === "no_link");

    const moved = await changeNumberWithCode(a.id, newPhone, "555555", { verify: verified(a.id), change });
    const row = await db.whatsAppLink.findUnique({ where: { userId: a.id } });
    check("the right code moves the link to the new number", moved.ok && row?.phone === newPhone);
    check("the new number has opened no window (lastInboundAt cleared)", row?.lastInboundAt === null);
    const { userForVerifiedPhone } = await import("../src/modules/whatsapp");
    check("the new number signs in to the same account", (await userForVerifiedPhone(newPhone))?.userId === a.id);
    check("the old number no longer finds the account", (await db.whatsAppLink.findUnique({ where: { phone: oldPhone } })) === null);
  } finally {
    for (const id of [a.id, b.id, c.id]) if (await db.user.count({ where: { id } })) await deleteAccount(id);
  }
}

async function main() {
  await offline();
  await chat();
  if (process.env.DATABASE_URL) await changeNumberChecks();
  if (process.env.DATABASE_URL) await database();
  else console.log("skip the session checks (no DATABASE_URL)");
  console.log(failed ? `FAIL phone-code (${failed})` : "PASS phone-code");
  process.exit(failed ? 1 : 0);
}

main().finally(() => db.$disconnect());
