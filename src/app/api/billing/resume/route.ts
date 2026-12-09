import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit";
import { resume } from "@/modules/billing";
import { billingErrorResponse } from "../errors";

// Phase B (docs/payments/TDD.md 6): undo a cancel before the paid month ends.
export const dynamic = "force-dynamic";

export async function POST() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const limit = await rateLimit(`billing-manage:${user.id}`, 20, 3600);
  if (!limit.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  try {
    return NextResponse.json(await resume(user.id));
  } catch (error) {
    return billingErrorResponse(error);
  }
}
