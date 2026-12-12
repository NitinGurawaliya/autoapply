import { db } from "@/lib/db";
import { trackOf } from "@/modules/jobs/gate";

export type GuestSwipeResult = { ok: true } | { ok: false; error: "sign_in_required" | "not_found" | "already_swiped" };

/**
 * D5 guest feed (docs/journey/TDD.md 4.5 step 6): a guest's Skip, an ordinary left Swipe of the guest's user, so the
 * feed leaves the job out and it carries over on claim (the guest is the account, or claim.ts copies it). A guest never
 * applies: a right swipe is refused here before anything is read or written; the pending job goes out only after the
 * claim, through the signed-in /api/swipes.
 */
export async function guestSwipe(guestUserId: string, jobId: string, direction: "left" | "right"): Promise<GuestSwipeResult> {
  if (direction !== "left") return { ok: false, error: "sign_in_required" };
  const job = await db.job.findUnique({ where: { id: jobId }, select: { source: true, title: true, track: true, roleFamily: true, readingCurrent: true } });
  if (!job) return { ok: false, error: "not_found" };
  try {
    await db.swipe.create({ data: { userId: guestUserId, jobId, direction: "left", family: trackOf(job) } });
  } catch {
    return { ok: false, error: "already_swiped" };
  }
  return { ok: true };
}
