import { NextResponse } from "next/server";
import { z } from "zod";
import { clientAddress } from "@/lib/cloudflare";
import { phoneSignInEnabled, sendPhoneCode } from "@/modules/whatsapp";

// Y11 (docs/whatsapp-onboarding/TDD.md 4.5 S2, 6): send a sign-in code to a number on WhatsApp. The answer is the same
// for a number with and without an account. No number or code is logged.
export const runtime = "nodejs";

const body = z.object({ phone: z.string().min(4).max(32) });

export async function POST(req: Request) {
  if (!phoneSignInEnabled()) return NextResponse.json({ error: "code_unavailable" }, { status: 503 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_number" }, { status: 400 });
  const ip = clientAddress(req.headers);
  const result = await sendPhoneCode("signin", parsed.data.phone, { ip });
  if (result.ok) return NextResponse.json({ sent: true, resendIn: result.resendIn });
  if (result.error === "rate_limited") {
    const wait = result.retryAfterSeconds ?? 900;
    return NextResponse.json({ error: "rate_limited", retryAfterSeconds: wait }, { status: 429, headers: { "Retry-After": String(wait) } });
  }
  if (result.error === "not_on_whatsapp") return NextResponse.json({ error: "not_on_whatsapp" }, { status: 422 });
  if (result.error === "code_unavailable") return NextResponse.json({ error: "code_unavailable" }, { status: 503 });
  return NextResponse.json({ error: result.error }, { status: 400 });
}
