import type { Job } from "pg-boss";
import { warmNow } from "@/modules/whatsapp/worker";

/**
 * Y15 (docs/whatsapp-onboarding/TDD.md 4.2, 4.5 S1 step 7): a new user's feed, built while they answer the last onboarding
 * steps, then `feed_ready` into their inbound group. The log line names the outcome, the seconds and the user id's last 4
 * characters (the build time is the number Y15 measures, TDD 4.6).
 */
export async function handleWhatsAppWarm(jobs: Job<{ userId: string; group: string }>[]) {
  for (const job of jobs) {
    if (!job.data?.userId || !job.data.group) continue;
    const started = Date.now();
    const outcome = await warmNow(job.data);
    console.log(`whatsapp warm …${job.data.userId.slice(-4)}: ${outcome} in ${Math.round((Date.now() - started) / 1000)} s`);
  }
}
