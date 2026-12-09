import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { billingView } from "@/modules/billing";

// Phase B (docs/payments/TDD.md 6): the user's plan, today's applications and the free allowance.
export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await billingView(user.id), { headers: { "Cache-Control": "private, no-store" } });
}
