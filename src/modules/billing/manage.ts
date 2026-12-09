import { db } from "@/lib/db";
import { dailyUsage, loadRules } from "@/modules/governance";
import { billingConfigured, DodoError, patchSubscription, portalSession } from "./dodo";
import { planOf, proPlanOn } from "./entitlement";
import { BillingError, finishCheckout } from "./checkout";
import { syncSubscription } from "./sync";

/**
 * Phase B (docs/payments/TDD.md 4.3, 4.7, 6): what the user sees and does about their plan, the reconcile that heals a
 * missed webhook, and the cancel that account deletion runs first.
 */

export type BillingView = {
  enabled: boolean;
  plan: "free" | "pro";
  status: string | null;
  until: string | null;
  cancelAtPeriodEnd: boolean;
  usedToday: number;
  freePerDay: number;
};

export async function billingView(userId: string): Promise<BillingView> {
  const [{ plan, subscription, until }, usedToday] = await Promise.all([planOf(userId), dailyUsage(userId)]);
  return {
    enabled: proPlanOn() && billingConfigured(),
    plan,
    status: subscription?.status ?? null,
    until: until?.toISOString() ?? null,
    cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
    usedToday,
    freePerDay: loadRules().free_applies_per_day,
  };
}

const RENEWING = ["active", "past_due", "on_hold", "paused", "pending"];

function refused(error: unknown): never {
  if (error instanceof DodoError) throw new BillingError(error.transient ? "provider_unavailable" : "provider_refused");
  throw error;
}

/** Cancel at the end of the paid month: Pro stays until then. */
export async function cancelAtPeriodEnd(userId: string) {
  const sub = await db.subscription.findFirst({ where: { userId, status: { in: ["active", "past_due"] }, cancelAtPeriodEnd: false }, orderBy: { createdAt: "desc" } });
  if (!sub) {
    // A second tap, or another tab: already cancelling is the answer, not an error.
    if (await db.subscription.count({ where: { userId, status: { in: ["active", "past_due"] }, cancelAtPeriodEnd: true } })) return billingView(userId);
    throw new BillingError("not_found");
  }
  try {
    await patchSubscription(sub.id, { cancel_at_next_billing_date: true });
    await syncSubscription(sub.id, { hintUserId: userId });
  } catch (error) {
    refused(error);
  }
  return billingView(userId);
}

/** Undo a cancel before the paid month ends. */
export async function resume(userId: string) {
  const sub = await db.subscription.findFirst({ where: { userId, status: { in: ["active", "past_due"] }, cancelAtPeriodEnd: true }, orderBy: { createdAt: "desc" } });
  if (!sub) {
    if (await db.subscription.count({ where: { userId, status: { in: ["active", "past_due"] }, cancelAtPeriodEnd: false } })) return billingView(userId);
    throw new BillingError("not_found");
  }
  try {
    await patchSubscription(sub.id, { cancel_at_next_billing_date: false });
    await syncSubscription(sub.id, { hintUserId: userId });
  } catch (error) {
    refused(error);
  }
  return billingView(userId);
}

/** Dodo's customer portal: payment method (an on-hold renewal is paid there), invoices, cancel. */
export async function portalLink(userId: string, returnUrl: string) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { billingCustomerId: true } });
  if (!user?.billingCustomerId) throw new BillingError("not_found");
  try {
    return (await portalSession(user.billingCustomerId, returnUrl)).link;
  } catch (error) {
    refused(error);
  }
}

/**
 * Account deletion (modules/account deleteAccount) runs this first: nothing keeps renewing for someone who has left.
 * Dodo down throws, so the deletion is tried again rather than leaving a live mandate behind; a subscription Dodo no
 * longer knows (404) is let go.
 */
export async function cancelAllForDeletion(userId: string) {
  const subs = await db.subscription.findMany({ where: { userId, status: { in: RENEWING } }, select: { id: true } });
  for (const sub of subs) {
    try {
      await patchSubscription(sub.id, { status: "cancelled" });
    } catch (error) {
      if (error instanceof DodoError && !error.transient) continue;
      throw error;
    }
  }
  return subs.length;
}

/**
 * The reconcile (worker, hourly): asks Dodo about subscriptions whose paid month passed or that were not read for a day
 * while they matter, and settles checkouts left open for 2 hours (paid → the sync; else abandoned).
 */
export async function reconcileStale(now = new Date(), limit = 50) {
  const day = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const hours6 = new Date(now.getTime() - 6 * 60 * 60 * 1000);
  const subs = await db.subscription.findMany({
    where: {
      OR: [
        { status: { in: ["active", "past_due"] }, OR: [{ paidThrough: { lt: now } }, { syncedAt: { lt: day } }] },
        { status: { in: ["pending", "on_hold", "paused"] }, syncedAt: { lt: hours6 } },
        { status: "cancelled", paidThrough: { gt: now }, syncedAt: { lt: day } },
      ],
    },
    orderBy: { syncedAt: "asc" },
    take: limit,
    select: { id: true, userId: true },
  });
  let synced = 0;
  let failed = 0;
  for (const sub of subs) {
    try {
      await syncSubscription(sub.id, { hintUserId: sub.userId });
      synced += 1;
    } catch {
      failed += 1;
    }
  }
  const attempts = await db.checkoutAttempt.findMany({
    where: { status: "open", createdAt: { lt: new Date(now.getTime() - 2 * 60 * 60 * 1000) } },
    take: limit,
    select: { id: true, userId: true },
  });
  let abandoned = 0;
  for (const attempt of attempts) {
    try {
      const state = await finishCheckout(attempt.userId, attempt.id);
      if (state === "closed") {
        await db.checkoutAttempt.update({ where: { id: attempt.id }, data: { status: "abandoned" } });
        abandoned += 1;
      }
    } catch {
      failed += 1;
    }
  }
  return { checked: subs.length, synced, attempts: attempts.length, abandoned, failed };
}
