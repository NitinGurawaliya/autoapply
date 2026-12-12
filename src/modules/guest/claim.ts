import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { upsert, type AnswerSource } from "@/modules/answers";
import { profileSchema, type ParsedProfile } from "@/modules/profile";
import { saveParsedResume } from "@/modules/profile/parseResume";
import { normalizePhone, phoneKey, testNumbers } from "@/modules/whatsapp/state";
import { deleteGuest } from "./sweep";
import { guestTag } from "./token";

/**
 * D5a (docs/journey/TDD.md 4.6 step 3): after a good WhatsApp code (or a Google sign-in, step 5) the guest becomes, or
 * moves into, the account. Under a per-number advisory lock, and only while the guest's GuestSession still exists, so two
 * tabs entering the code at once give one claim and one no-op that signs in the same user.
 *
 * - Nobody holds the number: the guest IS the account, in one transaction (createdVia phone_web, the WhatsAppLink made as
 *   createPhoneUser does, isTest from WHATSAPP_TEST_NUMBERS, the GuestSession gone). No row moves.
 * - The number has an account (`target`): the guest's resume replaces the target's (today's replace rules; read from the
 *   guest's profile, so no model call and the fixes carry), the sheet's two answers overwrite the target's, the guest's
 *   other answers fill only keys the target has none for; then the guest is deleted after the lock is released.
 */

/** The two the sheet asks; the only answers that overwrite an account's own. */
export const SHEET_KEYS = ["notice_period", "expected_ctc"] as const;

export type ClaimResult =
  | { ok: true; claimed: "new" | "existing"; userId: string }
  | { ok: false; error: "no_guest" | "invalid_number" | "account_unavailable" | "no_resume" };

export type ClaimTarget = { kind: "phone"; phone: string } | { kind: "user"; userId: string };

export async function claimGuest(guestUserId: string, target: ClaimTarget, now = new Date()): Promise<ClaimResult> {
  const phone = target.kind === "phone" ? normalizePhone(target.phone) : null;
  if (target.kind === "phone" && !phone) return { ok: false, error: "invalid_number" };
  const lockKey = phone ? `guest-claim:${phoneKey(phone)}` : `guest-claim-user:${(target as { userId: string }).userId}`;

  const result = await db.$transaction(
    async (tx): Promise<ClaimResult & { deleteAfter?: string; phoneAnswer?: string }> => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      const guest = await tx.user.findUnique({ where: { id: guestUserId }, select: { createdVia: true, guestSession: { select: { id: true } } } });
      const link = phone ? await tx.whatsAppLink.findUnique({ where: { phone }, select: { userId: true } }) : null;
      const targetId = target.kind === "user" ? target.userId : link?.userId ?? null;

      // Claimed already (the other tab): the same user signs in, nothing moves again.
      if (!guest || guest.createdVia !== "guest" || !guest.guestSession) {
        if (targetId) return { ok: true, claimed: targetId === guestUserId ? "new" : "existing", userId: targetId };
        return { ok: false, error: "no_guest" };
      }
      const asTest = phone ? testNumbers().includes(phone) : false;

      if (!targetId && phone) {
        await tx.user.update({ where: { id: guestUserId }, data: { createdVia: "phone_web" } });
        await tx.whatsAppLink.create({ data: { userId: guestUserId, phone, source: "phone_code", consentAt: now, linkedAt: now, lastInboundAt: null } });
        await tx.profile.updateMany({ where: { userId: guestUserId }, data: { isTest: asTest } });
        // D5b: "This is you?" no longer asks a guest for a phone its resume lacks; the verified number is it.
        const noPhone = await tx.profile.updateMany({ where: { userId: guestUserId, OR: [{ phone: null }, { phone: "" }] }, data: { phone } });
        await tx.guestSession.delete({ where: { userId: guestUserId } });
        return { ok: true, claimed: "new", userId: guestUserId, ...(noPhone.count > 0 ? { phoneAnswer: phone } : {}) };
      }
      if (!targetId || targetId === guestUserId) return { ok: false, error: "no_guest" };

      // The account must be a live, non-guest user, and a test profile only takes a test number's guest (and the reverse).
      const account = await tx.user.findUnique({ where: { id: targetId }, select: { createdVia: true, profile: { select: { isTest: true } } } });
      if (!account || account.createdVia === "guest") return { ok: false, error: "account_unavailable" };
      if (phone && account.profile && account.profile.isTest !== asTest) return { ok: false, error: "account_unavailable" };

      const moved = await moveInto(guestUserId, targetId);
      if (!moved) return { ok: false, error: "no_resume" };
      await tx.guestSession.delete({ where: { userId: guestUserId } });
      return { ok: true, claimed: "existing", userId: targetId, deleteAfter: guestUserId };
    },
    { maxWait: 20_000, timeout: 60_000 },
  );

  if (result.ok && result.deleteAfter) {
    // After the commit, outside the lock: the guest's rows and its FileBlob (deleteGuest checks it is still a guest).
    await deleteGuest(result.deleteAfter).catch((error) => console.error(`guest claim: delete ${guestTag(result.deleteAfter!)} failed: ${error instanceof Error ? error.message.slice(0, 80) : "error"}`));
  }
  if (!result.ok) return result;
  // The number as the user's own answer, as a phone the resume had would be (after the commit; idempotent).
  if (result.phoneAnswer) await upsert(result.userId, { key: "phone", question: "Phone", answer: result.phoneAnswer, source: "user" }).catch(() => undefined);
  return { ok: true, claimed: result.claimed, userId: result.userId };
}

/**
 * The existing-number move (TDD 4.6): resume first (the target's file and profile, today's replace rules), then the
 * answers. Each write is idempotent, so a failure part-way leaves the guest in place and a retry finishes the move.
 */
async function moveInto(guestUserId: string, targetId: string): Promise<boolean> {
  const profile = await db.profile.findUnique({ where: { userId: guestUserId } });
  const file = profile?.resumeKey ? await storage.get(profile.resumeKey) : null;
  if (!profile || !file) return false;
  const columns = profileSchema.safeParse({
    fullName: profile.fullName, email: profile.email, phone: profile.phone, city: profile.city, country: profile.country,
    linkedin: profile.linkedin, github: profile.github, portfolio: profile.portfolio, yearsExperience: profile.yearsExperience,
    currentTitle: profile.currentTitle, currentCompany: profile.currentCompany, skills: profile.skills, experience: profile.experience, education: profile.education,
  });
  const parsed: ParsedProfile = columns.success ? columns.data : (profile.rawJson as ParsedProfile);
  const saved = await saveParsedResume(targetId, file.bytes, { profile: parsed, resumeText: profile.resumeText ?? "", usedFallback: false }, { emailLater: true });
  if (!saved.ok) return false;

  const [mine, theirs] = await Promise.all([
    db.answer.findMany({ where: { userId: guestUserId }, select: { key: true, question: true, answer: true, source: true, context: true } }),
    db.answer.findMany({ where: { userId: targetId }, select: { key: true } }),
  ]);
  const has = new Set(theirs.map((row) => row.key));
  for (const row of mine) {
    const sheet = (SHEET_KEYS as readonly string[]).includes(row.key) && row.source === "user";
    if (!sheet && has.has(row.key)) continue;
    await upsert(targetId, { key: row.key, question: row.question, answer: row.answer, source: row.source as AnswerSource, context: (row.context ?? null) as never });
  }
  return true;
}
