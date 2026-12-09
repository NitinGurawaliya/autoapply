import { db } from "@/lib/db";

/**
 * Phase B (docs/payments/TDD.md 4.3): who is Pro, derived from the user's Subscription rows every time; there is no
 * plan flag to drift. Pro: `active` or `past_due` (Dodo's grace period keeps access); `cancelled` until the month already
 * paid for ends (if it was ever paid). An `active` row whose paid month ended more than STALE_GRACE ago is a renewal we have not heard about:
 * Pro for that grace while the reconcile asks Dodo (sync.ts reconcileStale). Everything else is Free.
 */

export const STALE_GRACE_MS = 3 * 24 * 60 * 60 * 1000;

export type SubscriptionState = { status: string; paidThrough: Date | null; activatedAt?: Date | null };

export type Plan = "free" | "pro";

export function entitled(sub: SubscriptionState, now = new Date()): boolean {
  const t = now.getTime();
  const until = sub.paidThrough?.getTime() ?? null;
  switch (sub.status) {
    case "active":
      return until === null || t <= until + STALE_GRACE_MS;
    case "past_due":
      return true;
    case "cancelled":
      // Only a month that was paid for: a checkout cancelled before its first charge never gave Pro.
      return Boolean(sub.activatedAt) && until !== null && t < until;
    default:
      return false;
  }
}

/** The date Pro runs to for an entitled row: the paid-through date (a renewing one renews then). */
export function entitledUntil(subs: SubscriptionState[], now = new Date()): Date | null {
  const dates = subs.filter((sub) => entitled(sub, now)).map((sub) => sub.paidThrough).filter((d): d is Date => d !== null);
  return dates.length === 0 ? null : new Date(Math.max(...dates.map((d) => d.getTime())));
}

export function planFrom(subs: SubscriptionState[], now = new Date()): Plan {
  return subs.some((sub) => entitled(sub, now)) ? "pro" : "free";
}

/** The free allowance and paywall are on only with PRO_PLAN=1; off, nobody is capped (today's behaviour). */
export function proPlanOn() {
  return process.env.PRO_PLAN === "1";
}

export async function planOf(userId: string, now = new Date()) {
  const subs = await db.subscription.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    select: { id: true, status: true, paidThrough: true, activatedAt: true, cancelAtPeriodEnd: true, customerId: true, amount: true, currency: true },
  });
  const plan = planFrom(subs, now);
  // The row the plan rests on (Pro), else the newest one, so the UI can say "on hold" or "payment failed".
  const current = subs.find((sub) => entitled(sub, now)) ?? subs[0] ?? null;
  return { plan, subscription: current, until: entitledUntil(subs, now) };
}
