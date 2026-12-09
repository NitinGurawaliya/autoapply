import { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { DodoError } from "./dodo";
import { verifyWebhook } from "./signature";
import { syncSubscription } from "./sync";

/**
 * Phase B (docs/payments/TDD.md 4.4): Dodo's webhook. Verified first (401, nothing stored, when it is not Dodo's), then
 * kept in the BillingEvent inbox by webhook-id, so a retried delivery is a repeat; then processed by reading Dodo's
 * current state (sync.ts). 200 when handled or when a retry cannot help; 500 only when trying again later can (Dodo or
 * our database down), so Dodo's retries (8 over ~28 hours) carry it.
 */

export type WebhookOutcome = { status: 200 | 401 | 500; result: string };

const envelope = z.object({ type: z.string().min(1), timestamp: z.string().optional(), data: z.record(z.string(), z.unknown()) });

// What of the payload is kept: ids, states and dates. No customer, billing address, card or contact field.
const KEEP = [
  "payload_type", "subscription_id", "payment_id", "refund_id", "dispute_id", "status", "payment_status", "product_id",
  "next_billing_date", "previous_billing_date", "cancel_at_next_billing_date", "cancelled_at", "expires_at", "error_code",
  "total_amount", "currency", "created_at", "charge_type",
];

function kept(data: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const key of KEEP) if (data[key] !== undefined) out[key] = data[key];
  const metadata = data.metadata as Record<string, unknown> | null | undefined;
  if (metadata && typeof metadata === "object") out.metadata = { userId: metadata.userId ?? null, attemptId: metadata.attemptId ?? null };
  return out;
}

const str = (value: unknown) => (typeof value === "string" && value ? value : null);

function occurredAt(timestamp: string | undefined) {
  const d = timestamp ? new Date(timestamp) : new Date();
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

export async function receiveBillingWebhook(raw: string, headers: Headers, now = Date.now()): Promise<WebhookOutcome> {
  const id = headers.get("webhook-id");
  const verdict = verifyWebhook(raw, { id, timestamp: headers.get("webhook-timestamp"), signature: headers.get("webhook-signature") }, process.env.DODO_PAYMENTS_WEBHOOK_KEY, now);
  if (!verdict.ok) {
    console.warn(`billing webhook: refused (${verdict.reason})`);
    return { status: 401, result: verdict.reason };
  }
  const webhookId = id!.slice(0, 200);

  let parsed: z.infer<typeof envelope> | null = null;
  try {
    const result = envelope.safeParse(JSON.parse(raw));
    parsed = result.success ? result.data : null;
  } catch {
    parsed = null;
  }
  if (!parsed) {
    // Signed by Dodo but not a shape we know: kept for a look, and not retried (the same bytes would come again).
    await db.billingEvent.upsert({
      where: { id: webhookId },
      create: { id: webhookId, type: "unreadable", occurredAt: new Date(now), processedAt: new Date(), error: "unreadable_payload", data: {} },
      update: { attempts: { increment: 1 } },
    });
    return { status: 200, result: "unreadable" };
  }

  const data = parsed.data;
  const subscriptionId = str(data.subscription_id);
  const paymentId = str(data.payment_id);
  const metadata = (data.metadata ?? {}) as Record<string, unknown>;
  const attemptId = str(metadata.attemptId);
  const hintUserId = str(metadata.userId) ?? undefined;

  // The inbox: the first delivery creates the row; a repeat of a processed one is answered at once.
  try {
    await db.billingEvent.create({
      data: { id: webhookId, type: parsed.type, objectId: subscriptionId ?? paymentId, occurredAt: occurredAt(parsed.timestamp), data: kept(data) as Prisma.InputJsonValue },
    });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) return { status: 500, result: "inbox_failed" };
    const earlier = await db.billingEvent.update({ where: { id: webhookId }, data: { attempts: { increment: 1 } }, select: { processedAt: true } });
    if (earlier.processedAt) return { status: 200, result: "duplicate" };
  }

  try {
    const result = await processEvent(parsed.type, { subscriptionId, attemptId, hintUserId, errorCode: str(data.error_code) });
    await db.billingEvent.update({
      where: { id: webhookId },
      data: { processedAt: new Date(), userId: result.userId ?? null, error: result.error ?? null },
    });
    return { status: 200, result: result.error ?? result.done };
  } catch (error) {
    const transient = !(error instanceof DodoError) || error.transient;
    const message = error instanceof DodoError ? `${error.status} ${error.code ?? ""}`.trim() : (error as Error).name;
    await db.billingEvent
      .update({ where: { id: webhookId }, data: transient ? { error: message } : { error: message, processedAt: new Date() } })
      .catch(() => undefined);
    console.warn(`billing webhook: ${parsed.type} ${transient ? "will be retried" : "not handled"} (${message})`);
    // A refusal from Dodo (say a "Send example" event with made-up ids, 404) cannot be fixed by a retry.
    return transient ? { status: 500, result: "retry" } : { status: 200, result: "dodo_refused" };
  }
}

type Processed = { done: string; userId?: string; error?: string };

async function processEvent(type: string, event: { subscriptionId: string | null; attemptId: string | null; hintUserId?: string; errorCode: string | null }): Promise<Processed> {
  const [resource] = type.split(".");
  const touchesSubscription = resource === "subscription" || resource === "payment" || resource === "refund" || resource === "dispute";

  // A failed first payment: the checkout attempt says so (the return page and the report read it).
  if (type === "payment.failed" && event.attemptId) {
    await db.checkoutAttempt.updateMany({ where: { id: event.attemptId, status: "open" }, data: { status: "failed", error: event.errorCode ?? "payment_failed" } });
  }

  if (!touchesSubscription || !event.subscriptionId) return { done: "stored" };
  const synced = await syncSubscription(event.subscriptionId, { hintUserId: event.hintUserId });
  if (!synced.ok) return { done: "stored", error: "unknown_user" };
  if (event.attemptId && (synced.status === "active" || synced.status === "past_due")) {
    await db.checkoutAttempt.updateMany({ where: { id: event.attemptId, userId: synced.userId, status: { in: ["open", "failed"] } }, data: { status: "paid", subscriptionId: synced.subscriptionId, error: null } });
  }
  return { done: synced.changed ? `synced ${synced.from ?? "new"} -> ${synced.status}` : "synced (no change)", userId: synced.userId };
}
