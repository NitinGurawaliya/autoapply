import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { clientAddress } from "@/lib/cloudflare";
import { phoneSignInEnabled, sendLinkCode } from "@/modules/whatsapp";

// Y12 (docs/whatsapp-onboarding/TDD.md 4.5 S4, 6): a signed-in user adds their number: a code (purpose `link`) to it on
// WhatsApp. Answers as /api/auth/phone/start, and 409 `number_in_use` when another account holds the number (no code sent).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const body = z.object({ phone: z.string().min(4).max(32) });

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!phoneSignInEnabled()) return NextResponse.json({ error: "code_unavailable" }, { status: 503 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_number" }, { status: 400 });
  const ip = clientAddress(req.headers);
  const result = await sendLinkCode(user.id, parsed.data.phone, ip);
  if (result.ok) return NextResponse.json({ sent: true, resendIn: result.resendIn });
  if (result.error === "number_in_use") return NextResponse.json({ error: "number_in_use" }, { status: 409 });
  if (result.error === "rate_limited") {
    const wait = result.retryAfterSeconds ?? 900;
    return NextResponse.json({ error: "rate_limited", retryAfterSeconds: wait }, { status: 429, headers: { "Retry-After": String(wait) } });
  }
  if (result.error === "not_on_whatsapp") return NextResponse.json({ error: "not_on_whatsapp" }, { status: 422 });
  if (result.error === "code_unavailable") return NextResponse.json({ error: "code_unavailable" }, { status: 503 });
  return NextResponse.json({ error: result.error }, { status: 400 });
}
