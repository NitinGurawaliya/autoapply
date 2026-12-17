import { PrismaAdapter } from "@auth/prisma-adapter";
import type { PrismaClient } from "@prisma/client";
import { cache } from "react";
import type { DefaultSession } from "next-auth";
import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import { db } from "@/lib/db";
import { ownServer } from "@/lib/own-server";
import { realEmail } from "@/lib/placeholder-email";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      /** Whether onboarding saved a profile; pages route on it without a query of their own. */
      hasProfile: boolean;
    } & DefaultSession["user"];
  }
}

type SessionRow = {
  sessionId: string;
  sessionToken: string;
  userId: string;
  expires: Date;
  email: string;
  emailVerified: Date | null;
  name: string | null;
  image: string | null;
  hasProfile: boolean;
};

// On our own server a signed-in person's session is kept in memory for SESSION_KEPT_MS, so each click does not ask the
// database again who they are. Signing out and deleting the account drop it at once (forgetSessions). Only sessions with
// a profile: without one, the next page after the resume must see it.
type Known = NonNullable<Awaited<ReturnType<NonNullable<ReturnType<typeof PrismaAdapter>["getSessionAndUser"]>>>>;
const SESSION_KEPT_MS = 20_000;
const sessionsHolder = globalThis as unknown as { wingmanSessions?: Map<string, { at: number; value: Known }> };
const sessions = (sessionsHolder.wingmanSessions ??= new Map());

/** Forget one session, or every kept session of a user. */
export function forgetSessions(which: { token: string } | { userId: string }) {
  if ("token" in which) sessions.delete(which.token);
  else for (const [token, kept] of sessions) if (kept.value.user.id === which.userId) sessions.delete(token);
}

// The adapter types a plain client; ours only leaves Job.terms out of reads, which the adapter never touches.
const adapter = PrismaAdapter(db as unknown as PrismaClient);

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: {
    ...adapter,
    // Every request reads its session once; the same query also says whether the user has a profile, so no
    // page needs another round trip for the user or the profile (~250 ms each from India).
    // One SQL join: Prisma's include would be three round trips (session, then user, then profile).
    async deleteSession(sessionToken) {
      forgetSessions({ token: sessionToken });
      await adapter.deleteSession?.(sessionToken);
      forgetSessions({ token: sessionToken });
    },
    async updateSession(session) {
      forgetSessions({ token: session.sessionToken });
      return adapter.updateSession?.(session);
    },
    async getSessionAndUser(sessionToken) {
      const kept = ownServer ? sessions.get(sessionToken) : undefined;
      if (kept && Date.now() - kept.at < SESSION_KEPT_MS && kept.value.session.expires.getTime() > Date.now()) return kept.value;
      const rows = await db.$queryRaw<SessionRow[]>`
        SELECT s."id" AS "sessionId", s."sessionToken", s."userId", s."expires",
               u."email", u."emailVerified", u."name", u."image",
               EXISTS (SELECT 1 FROM "Profile" p WHERE p."userId" = u."id") AS "hasProfile"
        FROM "Session" s JOIN "User" u ON u."id" = s."userId"
        WHERE s."sessionToken" = ${sessionToken}`;
      const row = rows[0];
      if (!row) return null;
      const value = {
        session: { id: row.sessionId, sessionToken: row.sessionToken, userId: row.userId, expires: row.expires },
        user: { id: row.userId, email: row.email, emailVerified: row.emailVerified, name: row.name, image: row.image, hasProfile: row.hasProfile },
      };
      if (ownServer && row.hasProfile) {
        if (sessions.size > 5000) sessions.clear();
        sessions.set(sessionToken, { at: Date.now(), value });
      }
      return value;
    },
  },
  providers: [Google],
  trustHost: true,
  session: { strategy: "database" },
  pages: { signIn: "/sign-in" },
  // D5a: no sign-in event claims a guest. The sheet's Google button claims at the end of its own flow
  // (api/guest/claim, re-review 1, 12 Dec), so a cancelled flow's intent is never used by another sign-in.
  callbacks: {
    session({ session, user }) {
      session.user.id = user.id;
      session.user.hasProfile = Boolean((user as { hasProfile?: boolean }).hasProfile);
      return session;
    },
  },
});

// Once per request: the layout and the page both ask. A phone-made user's placeholder email (Y10) reads as "". Pages need only the id, email and name, which the session
// read already returned, so this is no extra query.
export const getCurrentUser = cache(async () => {
  const session = await auth();
  if (!session?.user?.id) return null;
  return { id: session.user.id, email: realEmail(session.user.email), name: session.user.name ?? null, hasProfile: Boolean(session.user.hasProfile) };
});

/** Where a signed-in user starts: "/" and /sign-in are for visitors and send them on here. */
export const homePath = (user: { hasProfile: boolean }) => (user.hasProfile ? "/feed" : "/onboarding/resume");
