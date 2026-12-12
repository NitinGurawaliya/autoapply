import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { upsert, type AnswerSource } from "@/modules/answers";
import { profileSchema, type ParsedProfile } from "@/modules/profile";
import { saveParsedResume } from "@/modules/profile/parseResume";
import { normalizePhone, phoneKey, testNumbers } from "@/modules/whatsapp/state";
import { GUEST_CLAIMING } from "./store";
import { deleteGuest } from "./sweep";
import { guestTag } from "./token";

/**
 * D5a (docs/journey/TDD.md 4.6 step 3): after a good WhatsApp code (or a Google sign-in, step 5) the guest becomes, or
 * moves into, the account. Under the guest's own advisory lock (and the number's), with the guest's User row held FOR
 * UPDATE, and only while its GuestSession still exists, so two tabs (or the code and Google) at once give one claim and
 * one no-op that signs in the same user, and the sweep's deleteGuest, which marks the row first, never deletes an
 * account a claim has just made (security review, 12 Dec).
 *
 * - Nobody holds the number: the guest IS the account, in one transaction (createdVia phone_web, the WhatsAppLink made as
 *   createPhoneUser does, isTest from WHATSAPP_TEST_NUMBERS, the GuestSession gone). No row moves.
 * - The number has an account (`target`): the guest's resume replaces the target's (today's replace rules; read from the
 *   guest's profile, so no model call and the fixes carry), the sheet's two answers overwrite the target's, the guest's
 *   other answers fill only keys the target has none for, its feed skips are copied; then the guest is deleted. The move runs outside the
 *   transaction (its writes use their own connections, which a held transaction would starve at connection_limit=1):
 *   the guest is marked `guest_claiming` first, so no other claim, cookie or sweep touches it meanwhile, and put back to
 *   `guest` if the move fails.
 */


/** The two the sheet asks; the only answers that overwrite an account's own. */
export const SHEET_KEYS = ["notice_period", "expected_ctc"] as const;

export type ClaimResult =
  | { ok: true; claimed: "new" | "existing"; userId: string }
  | { ok: false; error: "no_guest" | "invalid_number" | "account_unavailable" | "no_resume" };

export type ClaimTarget = { kind: "phone"; phone: string } | { kind: "user"; userId: string };

/** For tests only: a resume save or an answer write that fails. */
type ClaimDeps = { saveResume?: typeof saveParsedResume; upsertAnswer?: typeof upsert };

export async function claimGuest(guestUserId: string, target: ClaimTarget, now = new Date(), deps: ClaimDeps = {}): Promise<ClaimResult> {
  const phone = target.kind === "phone" ? normalizePhone(target.phone) : null;
  if (target.kind === "phone" && !phone) return { ok: false, error: "invalid_number" };

  const result = await db.$transaction(
    async (tx): Promise<ClaimResult & { moveTo?: string; phoneAnswer?: string }> => {
      // One key per guest whichever way it is claimed; then the number's, always in this order (no deadlock).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`guest-claim:${guestUserId}`}))`;
      if (phone) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`guest-claim-phone:${phoneKey(phone)}`}))`;
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${guestUserId} FOR UPDATE`;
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

      await tx.user.update({ where: { id: guestUserId }, data: { createdVia: GUEST_CLAIMING } });
      return { ok: true, claimed: "existing", userId: targetId, moveTo: targetId };
    },
    { maxWait: 20_000, timeout: 20_000 },
  );

  if (result.ok && result.moveTo) {
    const moved = await moveInto(guestUserId, result.moveTo, deps.saveResume ?? saveParsedResume, deps.upsertAnswer ?? upsert).catch(() => false);
    if (!moved) {
      // Nothing half-done matters (each write is idempotent); the guest is a guest again and a new code retries.
      await db.user.updateMany({ where: { id: guestUserId, createdVia: GUEST_CLAIMING }, data: { createdVia: "guest" } });
      return { ok: false, error: "no_resume" };
    }
    await db.guestSession.deleteMany({ where: { userId: guestUserId } });
    // The guest's rows and its FileBlob (deleteGuest checks it is still a guest, here one being claimed).
    await deleteGuest(guestUserId, { claiming: true }).catch((error) => console.error(`guest claim: delete ${guestTag(guestUserId)} failed: ${error instanceof Error ? error.message.slice(0, 80) : "error"}`));
  }
  if (!result.ok) return result;
  // The number as the user's own answer, as a phone the resume had would be (after the commit; idempotent).
  if (result.phoneAnswer) await upsert(result.userId, { key: "phone", question: "Phone", answer: result.phoneAnswer, source: "user" }).catch(() => undefined);
  return { ok: true, claimed: result.claimed, userId: result.userId };
}

/**
 * The existing-number move (TDD 4.6): the answers, then the resume last (the target's file and profile, today's replace
 * rules). Each write is idempotent, so a failure part-way leaves the guest in place and a retry finishes the move.
 */
async function moveInto(guestUserId: string, targetId: string, saveResume: typeof saveParsedResume, upsertAnswer: typeof upsert): Promise<boolean> {
  const profile = await db.profile.findUnique({ where: { userId: guestUserId } });
  const file = profile?.resumeKey ? await storage.get(profile.resumeKey) : null;
  if (!profile || !file) return false;
  const columns = profileSchema.safeParse({
    fullName: profile.fullName, email: profile.email, phone: profile.phone, city: profile.city, country: profile.country,
    linkedin: profile.linkedin, github: profile.github, portfolio: profile.portfolio, yearsExperience: profile.yearsExperience,
    currentTitle: profile.currentTitle, currentCompany: profile.currentCompany, skills: profile.skills, experience: profile.experience, education: profile.education,
  });
  const parsed: ParsedProfile = columns.success ? columns.data : (profile.rawJson as ParsedProfile);

  // Re-review 3 (12 Dec): the answers first, the resume last. A move that fails before the end leaves the account's own
  // resume in place (at most the sheet's two answers, the person's own, are already there), and the retry finishes it.
  const [mine, theirs] = await Promise.all([
    db.answer.findMany({ where: { userId: guestUserId }, select: { key: true, question: true, answer: true, source: true, context: true } }),
    db.answer.findMany({ where: { userId: targetId }, select: { key: true } }),
  ]);
  const has = new Set(theirs.map((row) => row.key));
  for (const row of mine) {
    const sheet = (SHEET_KEYS as readonly string[]).includes(row.key) && row.source === "user";
    if (!sheet && has.has(row.key)) continue;
    await upsertAnswer(targetId, { key: row.key, question: row.question, answer: row.answer, source: row.source as AnswerSource, context: (row.context ?? null) as never });
  }
  // The guest feed's skips (TDD 4.6): the account keeps its own swipe where it has one for the same job.
  const skips = await db.swipe.findMany({ where: { userId: guestUserId, direction: "left" }, select: { jobId: true, family: true, createdAt: true } });
  if (skips.length > 0) await db.swipe.createMany({ data: skips.map((skip) => ({ userId: targetId, jobId: skip.jobId, direction: "left", family: skip.family, createdAt: skip.createdAt })), skipDuplicates: true });
  const saved = await saveResume(targetId, file.bytes, { profile: parsed, resumeText: profile.resumeText ?? "", usedFallback: false }, { emailLater: true });
  return saved.ok;
}
