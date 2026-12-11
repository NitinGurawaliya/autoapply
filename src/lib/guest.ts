import { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { guestTokenHash } from "@/modules/guest/token";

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

/** Whether the journey's signed-out upload is on: GUEST_ONBOARDING=1, and only with PHONE_SIGNIN=1 (the claim needs it). */
export function guestOnboardingEnabled(env: Record<string, string | undefined> = process.env) {
  return env.GUEST_ONBOARDING === "1" && env.PHONE_SIGNIN === "1";
}

export function setGuestCookie(response: NextResponse, token: string, secure: boolean) {
  response.cookies.set(guestCookieName(secure), token, { httpOnly: true, sameSite: "lax", path: "/", secure, maxAge: MAX_AGE_SECONDS });
  return response;
}

export function clearGuestCookie(response: NextResponse, secure: boolean) {
  response.cookies.set(guestCookieName(secure), "", { httpOnly: true, sameSite: "lax", path: "/", secure, maxAge: 0 });
  return response;
}

/** The raw cookie value from the request, whichever name it was set under. */
export async function guestToken(): Promise<string | null> {
  const jar = await cookies();
  return jar.get(guestCookieName(true))?.value || jar.get(guestCookieName(false))?.value || null;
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

/** The client's address from x-forwarded-for (first hop), or null. Hashed with addressKey before it is used anywhere. */
export function requestAddress(req: Request) {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip")?.trim() || null;
}
