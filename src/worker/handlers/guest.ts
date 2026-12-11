import type { Job } from "pg-boss";
import { db } from "@/lib/db";
import { guestRules } from "@/modules/governance";
import { guestTag, sweepGuests } from "@/modules/guest";
import { warmUser } from "@/modules/jobs/warm";

/**
 * D5a (docs/journey/TDD.md 4.2): `guest-warm` builds a guest's count and top cards with at most `guest_fit_jobs` jobs
 * judged and no prescan; for an account a claim just moved a resume into, the ordinary warm. Logs name the guest by the
 * last 6 characters of its id only.
 */
export async function handleGuestWarm(jobs: Job<{ userId: string }>[]) {
  for (const job of jobs) {
    const userId = job.data?.userId;
    if (!userId) continue;
    const user = await db.user.findUnique({ where: { id: userId }, select: { createdVia: true } });
    if (!user) continue;
    const started = Date.now();
    const guest = user.createdVia === "guest";
    const result = await warmUser(userId, guest ? { judgeCap: guestRules().fitJobs, guest: true } : {});
    console.log(`guest-warm ${guest ? guestTag(userId) : `…${userId.slice(-6)}`}: ${result.warmed ? "warmed" : "failed"} in ${Math.round((Date.now() - started) / 1000)} s`);
  }
}

/** `guest-sweep`: every 30 minutes; a failure is logged without ids and the next run tries again. */
export async function handleGuestSweep() {
  try {
    await sweepGuests();
  } catch (error) {
    console.error(`guest-sweep failed: ${error instanceof Error ? error.message.split("\n")[0].slice(0, 120) : "error"}`);
  }
}
