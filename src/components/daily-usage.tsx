import { dailySent, dailyUsage, loadRules } from "@/modules/governance";
import { planOf, proPlanOn } from "@/modules/billing";
import { UsagePill } from "@/components/patterns/top-bar";

/**
 * Today's sent applications, and near the cap what is left of it (the daily-cap rule counts every started one).
 * Phase B: with Pro switched on, a Free user's cap is the free allowance (docs/payments/TDD.md 5.2).
 */
export async function DailyUsage({ userId }: { userId: string }) {
  const rules = loadRules();
  const [sent, used, plan] = await Promise.all([
    dailySent(userId),
    dailyUsage(userId),
    proPlanOn() ? planOf(userId).then((result) => result.plan, () => "free" as const) : null,
  ]);
  const cap = plan === "free" ? Math.min(rules.free_applies_per_day, rules.max_applications_per_day) : rules.max_applications_per_day;
  return <UsagePill sent={sent} used={used} cap={cap} pro={plan === "pro"} />;
}
