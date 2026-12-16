import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { loadRules } from "@/modules/governance";
import { planOf, proMatches, proPlanOn } from "@/modules/billing";
import { AllMatches } from "./all-matches";

export const dynamic = "force-dynamic";

/**
 * Phase B, B6 (docs/payments/TDD.md 5.2, design/pro.html 3b): every job that matches the user's resume, ranked by fit and
 * fully readable, with only applying locked. A Pro user has nothing locked: their feed is the place for these.
 */
export default async function MatchesPage() {
  if (!proPlanOn()) notFound();
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  if (!user.hasProfile) redirect("/onboarding/resume");
  const [{ plan }, matches] = await Promise.all([planOf(user.id), proMatches(user.id, 100)]);
  if (plan === "pro") redirect("/feed");
  return <AllMatches matches={matches} freePerDay={loadRules().free_applies_per_day} />;
}
