import { db } from "@/lib/db";
import { placeholderEmail } from "@/lib/placeholder-email";
import { newGuestToken, guestTokenHash } from "./token";

/**
 * D5a (docs/journey/TDD.md 3 c, 4.3, 4.4): a guest is an ordinary User row with createdVia "guest" and a placeholder email,
 * reached only by its GuestSession (the cookie's hash). Made only once a resume is accepted; expires 24 h after that,
 * never extended. Its Profile, Answer, DailySet, CandidateBrief and FileBlob are ordinary rows of that user.
 */

export const GUEST_HOURS = 24;

/**
 * A guest's createdVia while its existing-account move runs (claim.ts), and once deleteGuest has marked it (sweep.ts).
 * Neither is "guest", so no cookie reaches it and no other claim takes it.
 */
export const GUEST_CLAIMING = "guest_claiming";
export const GUEST_DELETING = "guest_deleting";

export type NewGuest = { userId: string; sessionId: string; token: string; expiresAt: Date };

export async function createGuest(input: { addressKey: string | null; now?: Date }): Promise<NewGuest> {
  const now = input.now ?? new Date();
  const token = newGuestToken();
  const expiresAt = new Date(now.getTime() + GUEST_HOURS * 3600_000);
  const made = await db.user.create({
    data: { email: placeholderEmail(), createdVia: "guest", createdAt: now, guestSession: { create: { tokenHash: guestTokenHash(token), addressKey: input.addressKey, expiresAt, createdAt: now } } },
    select: { id: true, guestSession: { select: { id: true } } },
  });
  return { userId: made.id, sessionId: made.guestSession!.id, token, expiresAt };
}

/** Whether this user is still a guest (not claimed, not deleted). */
export async function isGuest(userId: string) {
  const row = await db.user.findUnique({ where: { id: userId }, select: { createdVia: true } });
  return row?.createdVia === "guest";
}
