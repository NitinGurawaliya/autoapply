import { cookies, headers } from "next/headers";
import type { NextResponse } from "next/server";
import { behindCloudflare, clientAddress } from "@/lib/cloudflare";
import { db } from "@/lib/db";
import { claimIntentValid, GOOGLE_INTENT_SECONDS, googleIntentOk, guestTokenHash, newClaimIntent } from "@/modules/guest/token";

/**
 * D5a (docs/journey/TDD.md 4.1, 4.9): the `wm_guest` cookie, the only way to a guest (a User with createdVia "guest").
 * It is not an Auth.js session, so `auth()` and `getCurrentUser()` answer a guest as signed out and every existing route
 * stays closed to them. 32 random bytes; the database keeps only their sha256. Web only: the worker never reads it.
 */

const MAX_AGE_SECONDS = 24 * 60 * 60;

/** `__Secure-` over HTTPS, as Auth.js's own cookie (lib/phone-session.ts). */
export function guestCookieName(secure: boolean) {
  return `${secure ? "__Secure-" : ""}wm_guest`;
}

/** Whether the journey's signed-out upload is on (lib/guest-gate.ts: env only). */
export { guestOnboardingEnabled } from "./guest-gate";

export function setGuestCookie(response: NextResponse, token: string, secure: boolean) {
  response.cookies.set(guestCookieName(secure), token, { httpOnly: true, sameSite: "lax", path: "/", secure, maxAge: MAX_AGE_SECONDS });
  return response;
}

export function clearGuestCookie(response: NextResponse, secure: boolean) {
  response.cookies.set(guestCookieName(secure), "", { httpOnly: true, sameSite: "lax", path: "/", secure, maxAge: 0 });
  return response;
}

/** Whether this request came over HTTPS: the proxy's x-forwarded-proto, else the site's own address. */
async function secureRequest() {
  const proto = (await headers()).get("x-forwarded-proto");
  if (proto) return proto.split(",")[0].trim() === "https";
  return (process.env.APP_URL || process.env.NEXTAUTH_URL || "").startsWith("https:");
}

/**
 * The raw cookie value from the request. Over HTTPS only the `__Secure-` name counts (security review, 12 Dec): a plain
 * `wm_guest` can be planted by anyone on the network over HTTP; a `__Secure-` cookie only by our own HTTPS responses.
 */
export async function guestToken(): Promise<string | null> {
  const jar = await cookies();
  return guestCookieFrom((name) => jar.get(name)?.value, await secureRequest());
}

/** Which cookie counts: over HTTPS the `__Secure-` one only, over HTTP the plain one (pure, for scripts/guest-test.ts). */
export function guestCookieFrom(read: (name: string) => string | undefined, secure: boolean): string | null {
  return read(guestCookieName(secure)) || null;
}

/** A claim intent for this guest (modules/guest/token.ts), or null without AUTH_SECRET. */
export function claimIntentFor(guest: CurrentGuest) {
  return newClaimIntent(guest.sessionId);
}

export function claimIntentOk(guest: CurrentGuest, value: unknown) {
  return claimIntentValid(value, guest.sessionId);
}

function claimCookieName(secure: boolean) {
  return `${secure ? "__Secure-" : ""}wm_claim`;
}

/**
 * The Google button's claim intent (a server action), bound to its one OAuth flow (modules/guest/token.ts
 * googleIntentOk): set as a cookie for five minutes and returned for the flow's redirect, `/api/guest/claim?c=`.
 */
export async function setClaimIntentCookie(guest: CurrentGuest): Promise<string | null> {
  const value = newClaimIntent(guest.sessionId, undefined, Date.now(), GOOGLE_INTENT_SECONDS);
  if (!value) return null;
  const secure = await secureRequest();
  (await cookies()).set(claimCookieName(secure), value, { httpOnly: true, sameSite: "lax", path: "/", secure, maxAge: GOOGLE_INTENT_SECONDS });
  return value;
}

/** Whether this redirect is the end of the flow that set the cookie; the cookie is used up either way (single use). */
export async function takeClaimIntentCookie(guest: CurrentGuest, fromUrl: string | null) {
  const jar = await cookies();
  const secure = await secureRequest();
  const value = jar.get(claimCookieName(secure))?.value;
  if (value) jar.delete(claimCookieName(secure));
  return googleIntentOk(value, fromUrl, guest.sessionId);
}

export type CurrentGuest = { userId: string; sessionId: string };

/** The guest this request's cookie names, or null: no cookie, an unknown or expired one, or a user no longer a guest. */
export async function currentGuest(): Promise<CurrentGuest | null> {
  const token = await guestToken();
  if (!token) return null;
  return guestByToken(token);
}

export async function guestByToken(token: string): Promise<CurrentGuest | null> {
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const row = await db.guestSession.findUnique({ where: { tokenHash: guestTokenHash(token) }, select: { id: true, userId: true, expiresAt: true, user: { select: { createdVia: true } } } });
  if (!row || row.expiresAt.getTime() <= Date.now() || row.user.createdVia !== "guest") return null;
  return { userId: row.userId, sessionId: row.id };
}

/** The guest routes check Origin against APP_URL, as the phone routes do (TDD 4.9 CSRF). */
export function sameOrigin(req: Request) {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  const allowed = [process.env.APP_URL, process.env.NEXTAUTH_URL, new URL(req.url).origin].filter(Boolean).map((url) => new URL(url as string).origin);
  return allowed.includes(origin);
}

/**
 * The client's address, or null; hashed with addressKey (by its IPv6 /64) before it is used anywhere. On Cloudflare its
 * own header (lib/cloudflare.ts); else only on Vercel, whose
 * edge sets x-real-ip and the first x-forwarded-for hop itself (security review, 12 Dec); anywhere else the headers are the
 * client's own words, so the address is null and every upload counts against the one shared key (TRUST_PROXY_HEADERS=1
 * for a host behind a proxy that overwrites them). A route handler has no socket address to fall back on.
 */
export function requestAddress(req: Request) {
  return addressFromHeaders(req.headers);
}

/** The same, from a server action's or a page's headers(). */
export function addressFromHeaders(headers: Headers) {
  if (behindCloudflare()) return clientAddress(headers);
  if (process.env.VERCEL !== "1" && process.env.TRUST_PROXY_HEADERS !== "1") return null;
  return headers.get("x-real-ip")?.trim() || headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
}
