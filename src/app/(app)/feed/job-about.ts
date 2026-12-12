"use server";

import { headers } from "next/headers";
import { getCurrentUser } from "@/lib/auth";
import { addressFromHeaders, currentGuest, guestOnboardingEnabled } from "@/lib/guest";
import { allowGuestRead } from "@/modules/guest";
import { boardLabel } from "@/lib/board-label";
import { db } from "@/lib/db";
import { describe, type DescriptionBlock } from "@/lib/description";

export type JobAbout = { blocks: DescriptionBlock[]; applyUrl: string; board: string | null };

/**
 * The description of the job on top of the deck, for the large-screen layout's right column (design/desktop.html).
 * The card's own facts, score and skills are already in the feed item; only the posting's text is fetched, as plain
 * blocks (lib/description.ts), the same as the job page shows it.
 */
export async function jobAbout(jobId: string): Promise<JobAbout | null> {
  const user = await getCurrentUser();
  if (!user) {
    // D5: a guest's deck shows the same pane; a posting is public, read under the guest's read limits.
    const guest = guestOnboardingEnabled() ? await currentGuest() : null;
    if (!guest) return null;
    const limit = await allowGuestRead("about", { guestUserId: guest.userId, ip: addressFromHeaders(await headers()) });
    if (!limit.ok) return null;
  }
  const job = await db.job.findUnique({ where: { id: jobId }, select: { description: true, applyUrl: true, source: true } });
  if (!job) return null;
  return { blocks: describe(job.description), applyUrl: job.applyUrl, board: boardLabel(job.source) };
}
