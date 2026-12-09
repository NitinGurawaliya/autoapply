import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { appOrigin } from "@/lib/job-slug";
import { rateLimit } from "@/lib/rate-limit";
import { portalLink } from "@/modules/billing";
import { billingErrorResponse } from "../errors";

// Phase B (docs/payments/TDD.md 6): Dodo's customer portal (payment method, invoices); an on-hold renewal is paid there.
export const dynamic = "force-dynamic";

export async function POST() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const limit = await rateLimit(`billing-manage:${user.id}`, 20, 3600);
  if (!limit.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  try {
    return NextResponse.json({ url: await portalLink(user.id, `${appOrigin()}/account`) });
  } catch (error) {
    return billingErrorResponse(error);
  }
}
