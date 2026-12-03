import { nudgeNow } from "@/modules/whatsapp/worker";

/**
 * Phase Y, Y3, Y5 and Y9 (docs/whatsapp/TDD.md 4.6, 4.15): the `whatsapp-nudge` cron, every 5 minutes: today's plan for each
 * linked user, the morning digest when due, and a new job the moment it comes in. The log line is counts only, never a number.
 */
export async function handleWhatsAppNudge() {
  const result = await nudgeNow();
  if (result.planned || result.digests || result.skipped || result.failed || result.drops || result.scanned) {
    console.log(`whatsapp nudge: planned ${result.planned}, digests ${result.digests}, no digest (set under 2 jobs) ${result.skipped}, feeds read ${result.scanned}, drops ${result.drops}, held ${result.held}, failed ${result.failed}`);
  }
}
