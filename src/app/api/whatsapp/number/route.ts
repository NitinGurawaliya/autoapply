import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { clientAddress } from "@/lib/cloudflare";
import { maskPhone, phoneSignInEnabled, sendChangeCode, verifyChangeCode } from "@/modules/whatsapp";

// Y16 (docs/whatsapp-onboarding/TDD.md 4.5 S6, 6): Change number. `{ phone }` sends a code to the new number (purpose
// change), answering as /api/auth/phone/start; `{ phone, code }` checks it and moves the link: 200 `{ changed, masked }`.
// 409 `number_in_use` when another account holds the new number (no code sent); 404 `no_link` for a user with no number.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const body = z.object({ phone: z.string().min(4).max(32), code: z.string().min(4).max(12).optional() });

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!phoneSignInEnabled()) return NextResponse.json({ error: "code_unavailable" }, { status: 503 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_number" }, { status: 400 });
  const { phone, code } = parsed.data;

  if (code !== undefined) {
    const result = await verifyChangeCode(user.id, phone, code);
    if (result.ok) return NextResponse.json({ changed: true, masked: maskPhone(result.phone) }, { headers: { "Cache-Control": "no-store" } });
    if (result.error === "number_in_use" || result.error === "test_number") return NextResponse.json({ error: result.error }, { status: 409 });
    if (result.error === "no_link") return NextResponse.json({ error: "no_link" }, { status: 404 });
    if (result.error === "no_user") return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    return NextResponse.json({ error: result.error, ...(result.triesLeft !== undefined ? { triesLeft: result.triesLeft } : {}) }, { status: 400 });
  }

  const ip = clientAddress(req.headers);
  const result = await sendChangeCode(user.id, phone, ip);
  if (result.ok) return NextResponse.json({ sent: true, resendIn: result.resendIn });
  if (result.error === "number_in_use") return NextResponse.json({ error: "number_in_use" }, { status: 409 });
  if (result.error === "no_link") return NextResponse.json({ error: "no_link" }, { status: 404 });
  if (result.error === "rate_limited") {
    const wait = result.retryAfterSeconds ?? 900;
    return NextResponse.json({ error: "rate_limited", retryAfterSeconds: wait }, { status: 429, headers: { "Retry-After": String(wait) } });
  }
  if (result.error === "not_on_whatsapp") return NextResponse.json({ error: "not_on_whatsapp" }, { status: 422 });
  if (result.error === "code_unavailable") return NextResponse.json({ error: "code_unavailable" }, { status: 503 });
  return NextResponse.json({ error: result.error }, { status: 400 });
}
