import { db } from "@/lib/db";
import { deleteAccount } from "@/modules/account";
import { GUEST_CLAIMING, GUEST_DELETING, GUEST_HOURS } from "./store";

/**
 * D5a (docs/journey/TDD.md 4.7): a guest is deleted 24 h after its upload (expiresAt, never extended) by `guest-sweep`
 * every 30 minutes, or at once by "Start over". Only ever a guest: a claimed user (createdVia phone_web, google) is refused,
 * and so is any user with an application, a subscription or a WhatsApp link, which a guest can never have.
 */

export type DeleteGuestResult = "deleted" | "not_guest" | "no_user" | "has_account_rows";

/**
 * `claiming`: also a guest whose existing-account move is running, for the claim itself and for one the sweep found stuck.
 * The row is marked `guest_deleting` first, by a conditional update that waits on a claim's FOR UPDATE (claim.ts): a claim
 * that commits first has made it an account (or `guest_claiming`), the update matches nothing, and nothing is deleted.
 */
export async function deleteGuest(userId: string, opts: { claiming?: boolean } = {}): Promise<DeleteGuestResult> {
  const from = ["guest", GUEST_DELETING, ...(opts.claiming ? [GUEST_CLAIMING] : [])];
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { createdVia: true, whatsapp: { select: { userId: true } }, _count: { select: { applications: true, subscriptions: true } } },
  });
  if (!user) return "no_user";
  if (!from.includes(user.createdVia)) return "not_guest";
  if (user.whatsapp || user._count.applications > 0 || user._count.subscriptions > 0) return "has_account_rows";
  const marked = await db.user.updateMany({ where: { id: userId, createdVia: { in: from } }, data: { createdVia: GUEST_DELETING } });
  if (marked.count === 0) return "not_guest";
  await deleteAccount(userId);
  return "deleted";
}

/**
 * The guests past their expiry, or with no GuestSession left and older than a day (a delete that stopped part-way
 * included); a claim's move stuck an hour past that too. At most `batch` a run.
 */
export async function expiredGuests(now = new Date(), batch = 200) {
  const dayAgo = new Date(now.getTime() - GUEST_HOURS * 3600_000);
  const past = (at: Date) => [{ guestSession: { expiresAt: { lt: at } } }, { guestSession: null, createdAt: { lt: dayAgo } }];
  const rows = await db.user.findMany({
    where: {
      OR: [
        { createdVia: { in: ["guest", GUEST_DELETING] }, OR: past(now) },
        { createdVia: GUEST_CLAIMING, OR: past(new Date(now.getTime() - 3600_000)) },
      ],
    },
    select: { id: true, createdVia: true },
    orderBy: { createdAt: "asc" },
    take: batch,
  });
  return rows.map((row) => ({ id: row.id, stuckClaim: row.createdVia === GUEST_CLAIMING }));
}

/**
 * One sweep; logs counts, never an id. `only`: a test's own guests, never anyone else's. One guest that fails is counted
 * and skipped, never in the way of the ones after it (the list is oldest first). `remove` is for tests.
 */
export async function sweepGuests(now = new Date(), only?: string[], remove: typeof deleteGuest = deleteGuest) {
  const rows = (await expiredGuests(now)).filter((row) => !only || only.includes(row.id));
  let deleted = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      if ((await remove(row.id, { claiming: row.stuckClaim })) === "deleted") deleted += 1;
    } catch {
      failed += 1;
    }
  }
  console.log(`guest-sweep: deleted ${deleted}${failed ? `, failed ${failed}` : ""}`);
  return { deleted, failed };
}
