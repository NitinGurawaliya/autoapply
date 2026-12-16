import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { billingView, proPlanOn } from "@/modules/billing";
import { ProReturn, type ReturnState } from "./pro-return";

export const dynamic = "force-dynamic";

const STATES: ReturnState[] = ["active", "pending", "failed", "closed"];

/**
 * Phase D, D9 (design/journey.html "Pro"; docs/payments/TDD.md 5): with no state in the address this is the pay page
 * (plan, today's charge, renewal, then Dodo's checkout); checkout comes back here with a state, after
 * /api/billing/return asked Dodo what happened. The state is only a hint for the first paint: the plan shown is the one
 * read here, and a pending one is read again until the bank answers.
 */
export default async function ProPage({ searchParams }: { searchParams: Promise<{ state?: string }> }) {
  if (!proPlanOn()) notFound();
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  if (!user.hasProfile) redirect("/onboarding/resume");
  const { state } = await searchParams;
  const view = await billingView(user.id);
  const hinted: ReturnState = STATES.includes(state as ReturnState) ? (state as ReturnState) : state === undefined ? "pay" : "closed";
  // Pro already (a webhook was faster than the redirect) wins over any hint.
  const initial: ReturnState = view.plan === "pro" ? "active" : hinted === "active" ? "pending" : hinted;
  return <ProReturn initial={initial} view={view} />;
}
