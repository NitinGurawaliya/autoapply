import { db } from "@/lib/db";
import { deleteAccount } from "@/modules/account";
import { GUEST_HOURS } from "./store";

/**
 * D5a (docs/journey/TDD.md 4.7): a guest is deleted 24 h after its upload (expiresAt, never extended) by `guest-sweep`
 * every 30 minutes, or at once by "Start over". Only ever a guest: a claimed user (createdVia phone_web, google) is refused,
 * and so is any user with an application, a subscription or a WhatsApp link, which a guest can never have.
 */

export type DeleteGuestResult = "deleted" | "not_guest" | "no_user" | "has_account_rows";

export async function deleteGuest(userId: string): Promise<DeleteGuestResult> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { createdVia: true, whatsapp: { select: { userId: true } }, _count: { select: { applications: true, subscriptions: true } } },
  });
  if (!user) return "no_user";
  if (user.createdVia !== "guest") return "not_guest";
  if (user.whatsapp || user._count.applications > 0 || user._count.subscriptions > 0) return "has_account_rows";
  await deleteAccount(userId);
  return "deleted";
}

/** The guests past their expiry, or with no GuestSession left and older than a day; at most `batch` a run. */
export async function expiredGuests(now = new Date(), batch = 200) {
  const rows = await db.user.findMany({
    where: {
      createdVia: "guest",
      OR: [{ guestSession: { expiresAt: { lt: now } } }, { guestSession: null, createdAt: { lt: new Date(now.getTime() - GUEST_HOURS * 3600_000) } }],
    },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: batch,
  });
  return rows.map((row) => row.id);
}

/** One sweep; logs a count, never an id. `only`: a test's own guests, never anyone else's. */
export async function sweepGuests(now = new Date(), only?: string[]) {
  const ids = (await expiredGuests(now)).filter((id) => !only || only.includes(id));
  let deleted = 0;
  for (const id of ids) {
    if ((await deleteGuest(id)) === "deleted") deleted += 1;
  }
  console.log(`guest-sweep: deleted ${deleted}`);
  return { deleted };
}
