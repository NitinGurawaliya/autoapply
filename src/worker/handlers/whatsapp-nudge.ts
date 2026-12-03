import { nudgeNow } from "@/modules/whatsapp/worker";

/**
 * Phase Y, Y3 (docs/whatsapp/TDD.md 4.6): the `whatsapp-nudge` cron, every 5 minutes: today's plan for each linked user, and
 * the morning digest where it is due. The log line is counts only, never a number.
 */
export async function handleWhatsAppNudge() {
  const result = await nudgeNow();
  if (result.planned || result.digests || result.skipped || result.failed) {
    console.log(`whatsapp nudge: planned ${result.planned}, digests ${result.digests}, no digest (set under 2 jobs) ${result.skipped}, failed ${result.failed}`);
  }
}
