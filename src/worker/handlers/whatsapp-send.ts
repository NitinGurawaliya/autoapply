import type { JobWithMetadata } from "pg-boss";
import { WhatsAppSendError } from "@/modules/whatsapp";
import { deliverNow, recordFailedSend } from "@/modules/whatsapp/worker";
import type { OutboxMessage } from "@/modules/whatsapp/outbox";

/**
 * Phase Y, Y4: one question or result for a linked user (docs/whatsapp/TDD.md 4.2, 4.10; modules/whatsapp/outbox.ts).
 * A failed send is retried by pg-boss (3 times, with backoff); the last failure is recorded as a failed outbound row and
 * the job ends there. The log line names the outcome only, never a number, a text or an answer.
 */
export async function handleWhatsAppSend(jobs: JobWithMetadata<{ userId: string; message: OutboxMessage }>[]) {
  for (const job of jobs) {
    const { userId, message } = job.data ?? ({} as { userId?: string; message?: OutboxMessage });
    if (!userId || !message?.applicationId || (message.type !== "question" && message.type !== "result")) continue;
    try {
      const outcome = await deliverNow(userId, message);
      if (outcome === "template_failed") await recordFailedSend(userId, message, "template_after_window_closed").catch(() => undefined);
      console.log(`whatsapp send (${message.type}): ${outcome}`);
    } catch (error) {
      const code = error instanceof WhatsAppSendError ? `${error.kind}${error.code ? `:${error.code}` : ""}` : "error";
      if ((job.retryCount ?? 0) < (job.retryLimit ?? 0)) throw new Error(`whatsapp send (${message.type}) failed: ${code}`);
      await recordFailedSend(userId, message, code).catch(() => undefined);
      console.warn(`whatsapp send (${message.type}): failed for good: ${code}`);
    }
  }
}
