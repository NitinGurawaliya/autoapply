import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { getSubscription, type DodoSubscription } from "./dodo";

/**
 * Phase B (docs/payments/TDD.md 4.3, 4.4, 4.7): the one writer of Subscription rows. It always reads Dodo's current
 * state (GET /subscriptions/{id}) and stores that, so a webhook delivered twice, late or out of order cannot move a user
 * backwards. One subscription at a time (an advisory lock on its id), and it writes only when something changed.
 */

const PAID = new Set(["active", "past_due"]);

export type SyncResult =
  | { ok: true; subscriptionId: string; userId: string; status: string; changed: boolean; from: string | null }
  | { ok: false; reason: "unknown_user"; subscriptionId: string };

function dateOrNull(value: string | null | undefined) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The user a Dodo subscription belongs to: our checkout's metadata, else a row we already have, else the customer id. */
async function ownerOf(sub: DodoSubscription, hintUserId?: string) {
  const fromMetadata = typeof sub.metadata?.userId === "string" ? sub.metadata.userId : null;
  for (const candidate of [fromMetadata, hintUserId ?? null]) {
    if (!candidate) continue;
    const user = await db.user.findUnique({ where: { id: candidate }, select: { id: true } });
    if (user) return user.id;
  }
  const existing = await db.subscription.findUnique({ where: { id: sub.subscription_id }, select: { userId: true } });
  if (existing) return existing.userId;
  const byCustomer = await db.user.findUnique({ where: { billingCustomerId: sub.customer.customer_id }, select: { id: true } });
  return byCustomer?.id ?? null;
}

export async function syncSubscription(subscriptionId: string, options: { hintUserId?: string; fetched?: DodoSubscription } = {}): Promise<SyncResult> {
  const sub = options.fetched ?? (await getSubscription(subscriptionId));
  const userId = await ownerOf(sub, options.hintUserId);
  if (!userId) return { ok: false, reason: "unknown_user", subscriptionId };

  const now = new Date();
  const next = {
    customerId: sub.customer.customer_id,
    productId: sub.product_id,
    status: sub.status,
    paidThrough: dateOrNull(sub.next_billing_date),
    cancelAtPeriodEnd: Boolean(sub.cancel_at_next_billing_date),
    amount: sub.recurring_pre_tax_amount,
    currency: sub.currency,
  };

  const outcome = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`billing-sub:${sub.subscription_id}`}))`;
    const before = await tx.subscription.findUnique({ where: { id: sub.subscription_id } });
    const activatedAt = before?.activatedAt ?? (PAID.has(next.status) ? now : null);
    const changed =
      !before ||
      before.status !== next.status ||
      before.paidThrough?.getTime() !== next.paidThrough?.getTime() ||
      before.cancelAtPeriodEnd !== next.cancelAtPeriodEnd ||
      before.amount !== next.amount ||
      before.activatedAt?.getTime() !== activatedAt?.getTime();
    if (!before) {
      await tx.subscription.create({ data: { id: sub.subscription_id, userId, ...next, activatedAt, syncedAt: now } });
    } else {
      await tx.subscription.update({ where: { id: sub.subscription_id }, data: changed ? { ...next, activatedAt, syncedAt: now } : { syncedAt: now } });
    }
    return { changed, from: before?.status ?? null };
  });

  // The customer id, kept on the user for the next checkout and the portal. Another user holding it (one email paying for
  // two accounts) keeps it; this subscription still belongs to this user.
  try {
    await db.user.updateMany({ where: { id: userId, billingCustomerId: null }, data: { billingCustomerId: next.customerId } });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
  }

  if (outcome.changed) console.log(`billing: ${sub.subscription_id} ${outcome.from ?? "new"} -> ${next.status}`);
  return { ok: true, subscriptionId: sub.subscription_id, userId, status: next.status, changed: outcome.changed, from: outcome.from };
}
