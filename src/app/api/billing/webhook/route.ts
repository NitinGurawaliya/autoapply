import { receiveBillingWebhook } from "@/modules/billing";

// Phase B (docs/payments/TDD.md 4.4): Dodo Payments' webhook. The body is read as text, never parsed first: the
// signature is over the raw bytes. 200 handled (or a repeat), 401 not Dodo's, 500 try again later.
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let outcome;
  try {
    outcome = await receiveBillingWebhook(await request.text(), request.headers);
  } catch {
    console.warn("billing webhook: not handled");
    outcome = { status: 500 as const, result: "error" };
  }
  return Response.json({ received: outcome.status === 200, result: outcome.result }, { status: outcome.status });
}
