import { randomBytes } from "node:crypto";
import type { NextResponse } from "next/server";
import { db } from "@/lib/db";

/**
 * Y11 (docs/whatsapp-onboarding/TDD.md 4.5 S2, 4.9): signs a user in after a WhatsApp code or a chat sign-in link, exactly
 * as Auth.js does with database sessions (src/lib/auth.ts): a Session row with a random token and the session cookie by
 * Auth.js's own name, so `auth()`, `getCurrentUser()`, the proxy and sign-out work unchanged. The Credentials provider
 * would need JWT sessions. This is the only code outside Auth.js that writes `Session`; web routes only.
 */

const MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // Auth.js's default session maxAge

/** Auth.js's cookie: `__Secure-` over HTTPS (@auth/core lib/utils/cookie.js). */
export function sessionCookieName(secure: boolean) {
  return `${secure ? "__Secure-" : ""}authjs.session-token`;
}

export type MintedSession = {
  name: string;
  value: string;
  options: { httpOnly: true; sameSite: "lax"; path: "/"; secure: boolean; expires: Date };
};

export async function createSession(userId: string, { secure, now = new Date() }: { secure: boolean; now?: Date }): Promise<MintedSession> {
  const value = randomBytes(32).toString("base64url");
  const expires = new Date(now.getTime() + MAX_AGE_SECONDS * 1000);
  await db.session.create({ data: { sessionToken: value, userId, expires } });
  return { name: sessionCookieName(secure), value, options: { httpOnly: true, sameSite: "lax", path: "/", secure, expires } };
}

export function setSessionCookie(response: NextResponse, session: MintedSession) {
  response.cookies.set(session.name, session.value, session.options);
  return response;
}

/** Whether the request came over HTTPS (Vercel and any proxy set x-forwarded-proto; Auth.js trusts the host too). */
export function isSecureRequest(req: Request) {
  const forwarded = req.headers.get("x-forwarded-proto");
  if (forwarded) return forwarded.split(",")[0].trim() === "https";
  return new URL(req.url).protocol === "https:";
}
