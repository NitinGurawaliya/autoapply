import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { maskPhone, phoneSignInEnabled, verifyLinkCode } from "@/modules/whatsapp";

// Y12 (docs/whatsapp-onboarding/TDD.md 4.5 S4, 6): the code typed; the number is linked to the signed-in user, who from
// then on signs in with it. 400 as /api/auth/phone/verify; 409 `number_in_use` or `test_number`.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const body = z.object({ phone: z.string().min(4).max(32), code: z.string().min(4).max(12) });

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!phoneSignInEnabled()) return NextResponse.json({ error: "code_unavailable" }, { status: 503 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "wrong" }, { status: 400 });
  const result = await verifyLinkCode(user.id, parsed.data.phone, parsed.data.code);
  if (result.ok) return NextResponse.json({ linked: true, masked: maskPhone(result.phone) }, { headers: { "Cache-Control": "no-store" } });
  if (result.error === "number_in_use" || result.error === "test_number") return NextResponse.json({ error: result.error }, { status: 409 });
  if (result.error === "no_user") return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ error: result.error, ...(result.triesLeft !== undefined ? { triesLeft: result.triesLeft } : {}) }, { status: 400 });
}
