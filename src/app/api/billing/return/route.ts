import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { appOrigin } from "@/lib/job-slug";
import { BillingError, finishCheckout } from "@/modules/billing";

// Phase B (docs/payments/TDD.md 4.3): where Dodo's checkout comes back to. Its query string is not trusted: the state
// comes from Dodo itself (finishCheckout), and the attempt must be the signed-in user's.
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const to = (state: string) => NextResponse.redirect(new URL(`/pro?state=${state}`, appOrigin()), 303);
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/sign-in", appOrigin()), 303);
  const attempt = url.searchParams.get("attempt");
  if (!attempt || attempt.length > 64) return to("closed");
  try {
    return to(await finishCheckout(user.id, attempt, url.searchParams.get("subscription_id")));
  } catch (error) {
    if (error instanceof BillingError && error.code === "not_found") return to("closed");
    console.warn(`billing return: ${(error as Error)?.name ?? "error"}`);
    return to("pending");
  }
}
