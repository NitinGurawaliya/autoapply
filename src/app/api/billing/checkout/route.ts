import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { appOrigin } from "@/lib/job-slug";
import { rateLimit } from "@/lib/rate-limit";
import { startCheckout } from "@/modules/billing";
import { billingErrorResponse } from "../errors";

// Phase B (docs/payments/TDD.md 4.3): opens Dodo's hosted checkout for Pro; a second tap within 30 minutes reuses it.
export const dynamic = "force-dynamic";

export async function POST() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!user.hasProfile) return NextResponse.json({ error: "profile_required" }, { status: 400 });
  const limit = await rateLimit(`billing-checkout:${user.id}`, 10, 3600);
  if (!limit.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } });
  try {
    const { url, reused } = await startCheckout(user.id, appOrigin());
    return NextResponse.json({ url, reused });
  } catch (error) {
    return billingErrorResponse(error);
  }
}
