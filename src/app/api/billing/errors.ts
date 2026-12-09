import { NextResponse } from "next/server";
import { BillingError } from "@/modules/billing";

// Phase B (docs/payments/TDD.md 6): one mapping from a billing refusal to an answer, for every billing route.
const STATUS: Record<BillingError["code"], number> = {
  not_configured: 503,
  already_pro: 409,
  payment_pending: 409,
  provider_unavailable: 502,
  provider_refused: 502,
  not_found: 404,
  price_mismatch: 503,
};

export function billingErrorResponse(error: unknown) {
  if (error instanceof BillingError) return NextResponse.json({ error: error.code }, { status: STATUS[error.code] });
  console.warn(`billing route: ${(error as Error)?.name ?? "error"}`);
  return NextResponse.json({ error: "server_error" }, { status: 500 });
}
