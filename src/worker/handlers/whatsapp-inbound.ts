import type { Job } from "pg-boss";
import { pruneStrangerMessages, type InboundMessage } from "@/modules/whatsapp";
import { inboundTiming } from "@/modules/whatsapp/webhook";
import { isInternalEvent, type InternalEvent } from "@/modules/whatsapp/resume";
import { handleInboundMessage, handleInternalEvent } from "@/modules/whatsapp/worker";

/**
 * Phase Y, Y2: one inbound WhatsApp message (docs/whatsapp/TDD.md 4.2, 4.5). The link flow and the stranger reply; from Y3 a
 * linked user's message goes to the conversation. The log line names the outcome only, never a number or a text.
 */
export async function handleWhatsAppInbound(jobs: Job<InboundMessage | InternalEvent>[]) {
  for (const job of jobs) {
    // Y13: an event the worker put in the user's group (a resume read or failed), in order with their messages.
    if (isInternalEvent(job.data)) {
      console.log(`whatsapp inbound (${job.data.internal}): ${await handleInternalEvent(job.data)}`);
      continue;
    }
    if (!job.data?.wamid || !job.data.from) continue;
    const startedAt = Date.now();
    const outcome = await handleInboundMessage(job.data);
    console.log(`whatsapp inbound (${job.data.kind}): ${outcome}`);
    // Y17 (docs/whatsapp-onboarding/TDD.md 4.14.2): where the reply's time went.
    console.log(inboundTiming(job.data, startedAt, Date.now()));
  }
  // Messages from numbers nobody linked are kept 24 hours (TDD 4.3).
  await pruneStrangerMessages().catch(() => undefined);
}
