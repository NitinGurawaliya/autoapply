import { nudgeNow } from "@/modules/whatsapp/worker";

/**
 * Phase Y, Y3 and Y5 (docs/whatsapp/TDD.md 4.6): the `whatsapp-nudge` cron, every 5 minutes: today's plan for each linked
 * user, the morning digest and the drops where they are due. The log line is counts only, never a number.
 */
export async function handleWhatsAppNudge() {
  const result = await nudgeNow();
  if (result.planned || result.digests || result.skipped || result.failed || result.drops || result.dropsGivenUp) {
    console.log(`whatsapp nudge: planned ${result.planned}, digests ${result.digests}, no digest (set under 2 jobs) ${result.skipped}, drops ${result.drops}, drops given up ${result.dropsGivenUp}, failed ${result.failed}`);
  }
}
