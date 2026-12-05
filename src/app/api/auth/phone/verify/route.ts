import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { createSession, isSecureRequest, setSessionCookie } from "@/lib/phone-session";
import { checkPhoneCode, phoneSignInEnabled, userForVerifiedPhone } from "@/modules/whatsapp";

// Y11 (docs/whatsapp-onboarding/TDD.md 4.5 S2, 6): the code from WhatsApp signs the person in: the number's account, or a
// new one (phone_web). The session is an Auth.js database session (lib/phone-session.ts).
export const runtime = "nodejs";

const body = z.object({ phone: z.string().min(4).max(32), code: z.string().min(4).max(12) });

export async function POST(req: Request) {
  if (!phoneSignInEnabled()) return NextResponse.json({ error: "code_unavailable" }, { status: 503 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "wrong" }, { status: 400 });
  const verified = await checkPhoneCode("signin", parsed.data.phone, parsed.data.code);
  if (!verified.ok) return NextResponse.json({ error: verified.error, ...(verified.triesLeft !== undefined ? { triesLeft: verified.triesLeft } : {}) }, { status: 400 });
  const user = await userForVerifiedPhone(verified.phone);
  if (!user) return NextResponse.json({ error: "code_unavailable" }, { status: 503 });
  const hasProfile = (await db.profile.count({ where: { userId: user.userId } })) > 0;
  const session = await createSession(user.userId, { secure: isSecureRequest(req) });
  return setSessionCookie(NextResponse.json({ next: hasProfile ? "/feed" : "/onboarding/resume", created: user.created }), session);
}
