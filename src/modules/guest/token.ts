import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** D5a (docs/journey/TDD.md 4.9): the guest cookie's value, 32 random bytes, and the only thing stored of it, its sha256. */
export function newGuestToken() {
  return randomBytes(32).toString("base64url");
}

export function guestTokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * The claim intent (security review, 12 Dec): a guest is claimed only by a sign-in its own sign-in sheet started, never by
 * whatever account signs in next in that browser. The sheet gets this after its two answers (api/guest/answers) and sends
 * it with the code; the Google button sets it as a cookie. `exp.hmac(guest session id, exp)`, keyed with AUTH_SECRET,
 * an hour; without a secret there is no intent and nothing is claimed (fail closed).
 */
export const CLAIM_INTENT_SECONDS = 60 * 60;

function intentMac(sessionId: string, exp: number, secret: string) {
  return createHmac("sha256", secret).update(`guest-claim:${sessionId}:${exp}`).digest("base64url");
}

export function newClaimIntent(sessionId: string, secret = process.env.AUTH_SECRET, now = Date.now(), seconds = CLAIM_INTENT_SECONDS): string | null {
  if (!secret) return null;
  const exp = Math.floor(now / 1000) + seconds;
  return `${exp}.${intentMac(sessionId, exp, secret)}`;
}

export function claimIntentValid(value: unknown, sessionId: string, secret = process.env.AUTH_SECRET, now = Date.now()): boolean {
  if (!secret || typeof value !== "string" || value.length > 100) return false;
  const [expText, mac] = value.split(".");
  const exp = Number(expText);
  if (!Number.isInteger(exp) || !mac || exp * 1000 <= now) return false;
  const want = Buffer.from(intentMac(sessionId, exp, secret));
  const got = Buffer.from(mac);
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * The Google button's intent (re-review 1, 12 Dec): bound to that one OAuth flow. The same value goes in a cookie and in
 * the flow's own redirect (`/api/guest/claim?c=`), and the claim happens there, never in a sign-in event: a flow that was
 * cancelled never reaches that redirect, and any other sign-in redirects elsewhere. Five minutes, single use (the
 * cookie is cleared on the first visit, matched or not).
 */
export const GOOGLE_INTENT_SECONDS = 5 * 60;

export function googleIntentOk(cookieValue: string | undefined | null, urlValue: string | undefined | null, sessionId: string, secret = process.env.AUTH_SECRET, now = Date.now()) {
  if (!cookieValue || !urlValue || cookieValue.length !== urlValue.length) return false;
  if (!timingSafeEqual(Buffer.from(cookieValue), Buffer.from(urlValue))) return false;
  return claimIntentValid(cookieValue, sessionId, secret, now);
}

/** How a log line names a guest (TDD 4.9): the last 6 characters of the id, never more. */
export function guestTag(userId: string) {
  return `guest ...${userId.slice(-6)}`;
}
