import { PrismaAdapter } from "@auth/prisma-adapter";
import type { PrismaClient } from "@prisma/client";
import { cache } from "react";
import type { DefaultSession } from "next-auth";
import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import { db } from "@/lib/db";
import { realEmail } from "@/lib/placeholder-email";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      /** Whether onboarding saved a profile; the proxy routes on it without a query of its own. */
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

// The adapter types a plain client; ours only leaves Job.terms out of reads, which the adapter never touches.
const adapter = PrismaAdapter(db as unknown as PrismaClient);

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: {
    ...adapter,
    // Every request reads its session once; the same query also says whether the user has a profile, so neither
    // the proxy nor the page needs another round trip for the user or the profile (~250 ms each from India).
    // One SQL join: Prisma's include would be three round trips (session, then user, then profile).
    async getSessionAndUser(sessionToken) {
      const rows = await db.$queryRaw<SessionRow[]>`
        SELECT s."id" AS "sessionId", s."sessionToken", s."userId", s."expires",
               u."email", u."emailVerified", u."name", u."image",
               EXISTS (SELECT 1 FROM "Profile" p WHERE p."userId" = u."id") AS "hasProfile"
        FROM "Session" s JOIN "User" u ON u."id" = s."userId"
        WHERE s."sessionToken" = ${sessionToken}`;
      const row = rows[0];
      if (!row) return null;
      return {
        session: { id: row.sessionId, sessionToken: row.sessionToken, userId: row.userId, expires: row.expires },
        user: { id: row.userId, email: row.email, emailVerified: row.emailVerified, name: row.name, image: row.image, hasProfile: row.hasProfile },
      };
    },
  },
  providers: [Google],
  trustHost: true,
  session: { strategy: "database" },
  pages: { signIn: "/sign-in" },
  events: {
    // D5a (docs/journey/TDD.md 4.6 step 5): "Signed up with Google before?" from the sign-in sheet. The guest cookie came
    // along; after Auth.js has the Google user, the guest's resume and answers move into it (the existing-account move).
    // Only with the claim intent the sheet's Google button set (lib/guest.ts): a Google sign-in from anywhere else in a
    // browser that holds a guest leaves that guest alone.
    // Loaded here, not at the top: the proxy reads this file and needs none of it.
    async signIn({ user }) {
      if (!user?.id) return;
      try {
        const guestLib = await import("@/lib/guest");
        if (!guestLib.guestOnboardingEnabled()) return;
        const guest = await guestLib.currentGuest();
        if (!guest || guest.userId === user.id) return;
        if (!(await guestLib.takeClaimIntentCookie(guest))) return;
        const { claimGuest } = await import("@/modules/guest");
        const claimed = await claimGuest(guest.userId, { kind: "user", userId: user.id });
        if (claimed.ok) {
          const { enqueueGuestWarm, enqueuePrescan } = await import("@/lib/queue");
          await enqueuePrescan(claimed.userId, "resume").catch(() => undefined);
          await enqueueGuestWarm(claimed.userId).catch(() => undefined);
          const { cookies } = await import("next/headers");
          const jar = await cookies();
          for (const secure of [true, false]) jar.delete(guestLib.guestCookieName(secure));
        }
      } catch (error) {
        console.error(`google guest claim failed: ${error instanceof Error ? error.message.split("\n")[0].slice(0, 80) : "error"}`);
      }
    },
  },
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
