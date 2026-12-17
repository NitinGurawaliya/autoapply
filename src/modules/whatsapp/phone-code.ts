import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { WhatsAppSendError } from "./client";
import { isOwnNumber, normalizePhone, phoneKey } from "./state";

/**
 * Y11 (docs/whatsapp-onboarding/TDD.md 4.5 S2, 4.7, 4.9): the phone number is how a person signs in (owner, 5 Dec, D5).
 * A 6-digit code goes to their number on WhatsApp (the authentication template `swipeapply_code`); typing it signs them
 * in (`signin`), adds the number to a Google account during the move (`link`) or moves the account to a new number
 * (`change`). `app` in the chat sends a one-time sign-in link instead (`chatlink`), the fallback when codes can't go.
 *
 * Stored: the HMAC of the number (`phoneKey`) and the HMAC of the code with PHONE_CODE_SECRET, never either in clear.
 * A code lasts 10 minutes, dies after `attempts` wrong tries, works once, and a new one closes the open ones. Nothing here
 * logs a number or a code. Dependencies come in, so every rule is tested offline (scripts/phone-code-test.ts).
 */

export type PhoneCodePurpose = "signin" | "link" | "change";

export type PhoneCodeRow = {
  id: string;
  phoneKey: string;
  purpose: string;
  userId: string | null;
  codeHash: string;
  expiresAt: Date;
  attempts: number;
  usedAt: Date | null;
  createdAt: Date;
};

export interface PhoneCodeStore {
  insert(row: { phoneKey: string; purpose: string; userId: string | null; codeHash: string; expiresAt: Date }): Promise<void>;
  /** Marks every open code of this number and purpose used. */
  closeOpen(phoneKey: string, purpose: string, now: Date): Promise<void>;
  /** The newest code of this number and purpose not yet used (expired or not). */
  newestOpen(phoneKey: string, purpose: string): Promise<PhoneCodeRow | null>;
  /** One more wrong try; returns the new count. */
  bumpAttempts(id: string): Promise<number>;
  /** Marks it used only if it is still unused; true for exactly one caller. */
  spend(id: string, now: Date): Promise<boolean>;
  findByHash(codeHash: string, purpose: string): Promise<PhoneCodeRow | null>;
}

export type PhoneCodeRules = { per15min: number; perDay: number; perIpPerHour: number; attempts: number; countries: string[] };

export type PhoneCodeDeps = {
  store: PhoneCodeStore;
  rules: PhoneCodeRules;
  /** PHONE_CODE_SECRET; without it nothing is sent (fail closed). */
  secret: string | undefined;
  /** Sends the code in the authentication template; throws WhatsAppSendError. */
  send: (phone: string, code: string) => Promise<void>;
  /** lib/rate-limit.ts rateLimit: counts one action against the key when allowed. */
  allow: (key: string, max: number, windowSeconds: number) => Promise<{ ok: boolean; retryAfterSeconds: number }>;
  now?: () => Date;
  randomCode?: () => string;
};

export const CODE_MINUTES = 10;
export const CHAT_LINK_MINUTES = 15;
export const RESEND_SECONDS = 30;

export type IssueResult =
  | { ok: true; resendIn: number }
  | { ok: false; error: "invalid_number" | "country" | "rate_limited" | "not_on_whatsapp" | "code_unavailable"; retryAfterSeconds?: number };

export type VerifyError = "invalid_number" | "wrong" | "expired" | "dead";

export type VerifyResult = { ok: true; phone: string; userId: string | null } | { ok: false; error: VerifyError; triesLeft?: number };

const sixDigits = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

function hashCode(secret: string, key: string, purpose: string, code: string) {
  return createHmac("sha256", secret).update(`${key}:${purpose}:${code}`).digest("hex");
}

function sameHash(a: string, b: string) {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** The client address as a short hash, so a rate-limit key never holds an address. */
export function addressKey(ip: string) {
  return createHash("sha256").update(ip).digest("hex").slice(0, 16);
}

export async function issueCode(purpose: PhoneCodePurpose, phoneInput: string, context: { userId?: string | null; ip?: string | null }, deps: PhoneCodeDeps): Promise<IssueResult> {
  const phone = normalizePhone(phoneInput);
  if (!phone || isOwnNumber(phone)) return { ok: false, error: "invalid_number" };
  if (!deps.rules.countries.some((code) => phone.startsWith(`+${code}`))) return { ok: false, error: "country" };
  if (!deps.secret) return { ok: false, error: "code_unavailable" };
  const key = phoneKey(phone);

  for (const [limitKey, max, seconds] of [
    [`phone-code-15m:${key}`, deps.rules.per15min, 900],
    [`phone-code-day:${key}`, deps.rules.perDay, 86_400],
    ...(context.ip ? [[`phone-code-ip:${addressKey(context.ip)}`, deps.rules.perIpPerHour, 3600] as const] : []),
  ] as const) {
    const allowed = await deps.allow(limitKey, max, seconds);
    if (!allowed.ok) return { ok: false, error: "rate_limited", retryAfterSeconds: allowed.retryAfterSeconds };
  }

  const code = (deps.randomCode ?? sixDigits)();
  try {
    await deps.send(phone, code);
  } catch (error) {
    // Nothing is stored for a code that never went: the old one, if any, still works.
    if (error instanceof WhatsAppSendError && error.kind === "number_unreachable") return { ok: false, error: "not_on_whatsapp" };
    return { ok: false, error: "code_unavailable" };
  }
  const now = (deps.now ?? (() => new Date()))();
  await deps.store.closeOpen(key, purpose, now);
  await deps.store.insert({ phoneKey: key, purpose, userId: context.userId ?? null, codeHash: hashCode(deps.secret, key, purpose, code), expiresAt: new Date(now.getTime() + CODE_MINUTES * 60_000) });
  return { ok: true, resendIn: RESEND_SECONDS };
}

export async function verifyCode(purpose: PhoneCodePurpose, phoneInput: string, codeInput: string, deps: PhoneCodeDeps): Promise<VerifyResult> {
  const phone = normalizePhone(phoneInput);
  if (!phone || !deps.secret) return { ok: false, error: "invalid_number" };
  const key = phoneKey(phone);
  const now = (deps.now ?? (() => new Date()))();
  const row = await deps.store.newestOpen(key, purpose);
  if (!row || row.expiresAt.getTime() <= now.getTime()) return { ok: false, error: "expired" };
  if (row.attempts >= deps.rules.attempts) return { ok: false, error: "dead" };
  const code = codeInput.replace(/\D/g, "");
  if (!sameHash(hashCode(deps.secret, key, purpose, code), row.codeHash)) {
    const attempts = await deps.store.bumpAttempts(row.id);
    const triesLeft = Math.max(0, deps.rules.attempts - attempts);
    return triesLeft === 0 ? { ok: false, error: "dead" } : { ok: false, error: "wrong", triesLeft };
  }
  if (!(await deps.store.spend(row.id, now))) return { ok: false, error: "expired" };
  return { ok: true, phone, userId: row.userId };
}

/** `app` in the chat: a one-time link that signs this number's user in. Null without the secret. */
export async function issueChatLink(userId: string, phone: string, deps: Pick<PhoneCodeDeps, "store" | "secret" | "now">): Promise<string | null> {
  if (!deps.secret) return null;
  const token = randomBytes(32).toString("base64url");
  const now = (deps.now ?? (() => new Date()))();
  await deps.store.insert({ phoneKey: phoneKey(phone), purpose: "chatlink", userId, codeHash: hashCode(deps.secret, "chatlink", "chatlink", token), expiresAt: new Date(now.getTime() + CHAT_LINK_MINUTES * 60_000) });
  return token;
}

export async function spendChatLink(token: string, deps: Pick<PhoneCodeDeps, "store" | "secret" | "now">): Promise<{ ok: true; userId: string } | { ok: false; error: "unknown" | "used" | "expired" }> {
  if (!deps.secret || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return { ok: false, error: "unknown" };
  const row = await deps.store.findByHash(hashCode(deps.secret, "chatlink", "chatlink", token), "chatlink");
  if (!row || !row.userId) return { ok: false, error: "unknown" };
  if (row.usedAt) return { ok: false, error: "used" };
  const now = (deps.now ?? (() => new Date()))();
  if (row.expiresAt.getTime() <= now.getTime()) return { ok: false, error: "expired" };
  if (!(await deps.store.spend(row.id, now))) return { ok: false, error: "used" };
  return { ok: true, userId: row.userId };
}

/** After a verified sign-in code: the number's user, or a new phone_web user (S2 step 4). */
export async function userForPhone(
  phone: string,
  deps: {
    findLinkByPhone: (phone: string) => Promise<{ userId: string } | null>;
    createPhoneUser: (input: { phone: string; name: null; source: "phone_code" }) => Promise<{ ok: true; userId: string } | { ok: false; reason: string }>;
  },
): Promise<{ userId: string; created: boolean } | null> {
  const link = await deps.findLinkByPhone(phone);
  if (link) return { userId: link.userId, created: false };
  const made = await deps.createPhoneUser({ phone, name: null, source: "phone_code" });
  if (made.ok) return { userId: made.userId, created: true };
  // Linked in the meantime by the chat: that user.
  const again = await deps.findLinkByPhone(phone);
  return again ? { userId: again.userId, created: false } : null;
}

/**
 * Y12 (TDD 4.5 S4, 6): `POST /api/whatsapp/link/verify`. The `link` code is checked; a code made for another user never
 * links (as expired, so nothing tells which); then the number is added to the signed-in user (identity.ts addNumber).
 */
/** Y16 (TDD 4.5 S6): Change number's second step: the code (purpose change) made for this user, then the link moved. */
export async function changeNumberWithCode(
  userId: string,
  phone: string,
  code: string,
  deps: {
    verify: (phone: string, code: string) => Promise<VerifyResult>;
    change: (userId: string, phone: string) => Promise<{ ok: true; phone: string } | { ok: false; reason: "invalid_number" | "number_in_use" | "test_number" | "no_user" | "no_link" }>;
  },
): Promise<{ ok: true; phone: string } | { ok: false; error: VerifyError | "number_in_use" | "test_number" | "no_user" | "no_link"; triesLeft?: number }> {
  const verified = await deps.verify(phone, code);
  if (!verified.ok) return verified;
  if (verified.userId !== userId) return { ok: false, error: "expired" };
  const changed = await deps.change(userId, verified.phone);
  return changed.ok ? changed : { ok: false, error: changed.reason };
}

export async function linkNumberWithCode(
  userId: string,
  phone: string,
  code: string,
  deps: {
    verify: (phone: string, code: string) => Promise<VerifyResult>;
    addNumber: (userId: string, phone: string) => Promise<{ ok: true; phone: string } | { ok: false; reason: "invalid_number" | "number_in_use" | "test_number" | "no_user" }>;
  },
): Promise<{ ok: true; phone: string } | { ok: false; error: VerifyError | "number_in_use" | "test_number" | "no_user"; triesLeft?: number }> {
  const verified = await deps.verify(phone, code);
  if (!verified.ok) return verified;
  if (verified.userId !== userId) return { ok: false, error: "expired" };
  const added = await deps.addNumber(userId, verified.phone);
  return added.ok ? added : { ok: false, error: added.reason };
}
