import { after, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { claimIntentOk, clearGuestCookie, currentGuest, guestOnboardingEnabled } from "@/lib/guest";
import { createSession, isSecureRequest, setSessionCookie } from "@/lib/phone-session";
import { enqueueGuestWarm, enqueuePrescan } from "@/lib/queue";
import { claimGuest } from "@/modules/guest";
import { checkPhoneCode, phoneSignInEnabled, userForVerifiedPhone } from "@/modules/whatsapp";

// Y11 (docs/whatsapp-onboarding/TDD.md 4.5 S2, 6): the code from WhatsApp signs the person in: the number's account, or a
// new one (phone_web). The session is an Auth.js database session (lib/phone-session.ts).
// D5a (docs/journey/TDD.md 4.6): with a guest cookie, the guest is claimed first: a new number makes the guest the account
// in place; a number with an account takes the guest's resume and the sheet's two answers, then the guest is deleted.
// Only when the sign-in sheet sent its claim intent (`claim`): a sign-in from anywhere else leaves the guest alone.
export const runtime = "nodejs";

const body = z.object({ phone: z.string().min(4).max(32), code: z.string().min(4).max(12), claim: z.string().max(100).optional() });

export async function POST(req: Request) {
  if (!phoneSignInEnabled()) return NextResponse.json({ error: "code_unavailable" }, { status: 503 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "wrong" }, { status: 400 });
  const guest = guestOnboardingEnabled() && parsed.data.claim !== undefined ? await currentGuest() : null;
  // The sheet's intent gone stale, or meant for another guest: refused before the code is checked, so it is not spent.
  if (parsed.data.claim !== undefined && (!guest || !claimIntentOk(guest, parsed.data.claim))) return NextResponse.json({ error: "claim_expired" }, { status: 409 });
  const verified = await checkPhoneCode("signin", parsed.data.phone, parsed.data.code);
  if (!verified.ok) return NextResponse.json({ error: verified.error, ...(verified.triesLeft !== undefined ? { triesLeft: verified.triesLeft } : {}) }, { status: 400 });
  const secure = isSecureRequest(req);

  if (guest) {
    const claimed = await claimGuest(guest.userId, { kind: "phone", phone: verified.phone }).catch(() => null);
    // The code is spent; the guest stays and nothing half-moved (TDD 4.10): the sheet asks for a new code.
    if (!claimed) return NextResponse.json({ error: "claim_failed" }, { status: 500 });
    if (!claimed.ok) return NextResponse.json({ error: claimed.error === "account_unavailable" ? "account_unavailable" : "claim_failed" }, { status: 409 });
    const userId = claimed.userId;
    after(async () => {
      await enqueuePrescan(userId, "resume").catch(() => undefined);
      if (claimed.claimed === "existing") await enqueueGuestWarm(userId).catch(() => undefined);
    });
    const session = await createSession(userId, { secure });
    return clearGuestCookie(setSessionCookie(NextResponse.json({ next: "/feed", created: claimed.claimed === "new", claimed: claimed.claimed }), session), secure);
  }

  const user = await userForVerifiedPhone(verified.phone);
  if (!user) return NextResponse.json({ error: "code_unavailable" }, { status: 503 });
  const hasProfile = (await db.profile.count({ where: { userId: user.userId } })) > 0;
  const session = await createSession(user.userId, { secure });
  return setSessionCookie(NextResponse.json({ next: hasProfile ? "/feed" : "/onboarding/resume", created: user.created }), session);
}
