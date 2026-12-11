// D5a (docs/journey/TDD.md 7): the guest and the claim, against the database with fixtures and no model.
// The cookie finds the guest; the guest is not an Auth.js session (and, with a dev server up, /api/swipes answers 401);
// a claim into a new number makes the guest the account in place; a claim into an existing number replaces its resume,
// keeps its own answers but the sheet's two, leaves its swipes and applications alone and deletes the guest and its file;
// a guest past 24 h is swept with every row gone; a claimed user is never swept; the upload limits refuse.
// npx tsx scripts/guest-test.ts   (GUEST_TEST_BASE=http://localhost:3000 for the HTTP check)
import { randomInt } from "node:crypto";
import { db } from "../src/lib/db";
import { guestByToken } from "../src/lib/guest";
import { placeholderEmail } from "../src/lib/placeholder-email";
import { rateLimit } from "../src/lib/rate-limit";
import { storage } from "../src/lib/storage";
import { deleteAccount } from "../src/modules/account";
import { upsert } from "../src/modules/answers";
import { allowGuestUpload, claimGuest, createGuest, deleteGuest, sweepGuests } from "../src/modules/guest";
import { sampleProfile } from "../src/modules/profile";
import { saveParsedResume } from "../src/modules/profile/parseResume";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail && !ok ? ` (${detail})` : ""}`);
}
const stamp = Date.now();
const ns = `test-guest-${stamp}-`;
const pdf = (tag: string) => new TextEncoder().encode(`%PDF-1.4\n% guest-test ${tag} ${stamp}\n%%EOF`);
const phone = () => `+9199${String(randomInt(10_000_000, 99_999_999))}`;

async function guestWithResume(tag: string, profile: Partial<typeof sampleProfile> = {}, now?: Date) {
  const made = await createGuest({ addressKey: null, now });
  const saved = await saveParsedResume(made.userId, pdf(tag), { profile: { ...sampleProfile, email: `guest-${tag}-${stamp}@example.org`, ...profile }, resumeText: `guest ${tag}`, usedFallback: false });
  if (!saved.ok) throw new Error(`fixture resume not saved: ${saved.failure}`);
  return made;
}

async function main() {
  const users: string[] = [];
  try {
    // 1. The cookie finds the guest; nothing else does.
    const first = await guestWithResume("one");
    users.push(first.userId);
    const found = await guestByToken(first.token);
    check("the cookie's token finds the guest", found?.userId === first.userId);
    const row = await db.guestSession.findUnique({ where: { userId: first.userId } });
    check("only the token's sha256 is stored", row !== null && row.tokenHash !== first.token && row.tokenHash.length === 64);
    check("a wrong token finds no guest", (await guestByToken(`${first.token.slice(0, -2)}xx`)) === null);
    check("expiresAt is 24 h after the upload", row !== null && Math.abs(row.expiresAt.getTime() - row.createdAt.getTime() - 24 * 3600_000) < 1000);
    // getCurrentUser reads Auth.js's session table (lib/auth.ts getSessionAndUser): the guest has none, so it is null.
    check("a guest has no Auth.js session (getCurrentUser is null)", (await db.session.count({ where: { OR: [{ userId: first.userId }, { sessionToken: first.token }] } })) === 0);
    const base = process.env.GUEST_TEST_BASE;
    if (base) {
      const response = await fetch(`${base}/api/swipes`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: `wm_guest=${first.token}` }, body: JSON.stringify({ jobId: "x", direction: "right" }) });
      check("/api/swipes answers 401 to a guest cookie", response.status === 401, String(response.status));
    } else {
      console.log("skip /api/swipes 401 (no GUEST_TEST_BASE)");
    }

    // 2. A new number: the guest is the account, in place.
    const newPhone = phone();
    const profileBefore = await db.profile.findUnique({ where: { userId: first.userId }, select: { id: true } });
    const claimedNew = await claimGuest(first.userId, { kind: "phone", phone: newPhone });
    check("a new number claims the guest in place", claimedNew.ok && claimedNew.claimed === "new" && claimedNew.userId === first.userId, JSON.stringify(claimedNew));
    const promoted = await db.user.findUnique({ where: { id: first.userId }, select: { createdVia: true, whatsapp: { select: { phone: true, source: true } }, guestSession: true, profile: { select: { id: true } } } });
    check("it is phone_web with the link, no GuestSession, the same profile row", promoted?.createdVia === "phone_web" && promoted.whatsapp?.phone === newPhone && promoted.whatsapp.source === "phone_code" && !promoted.guestSession && promoted.profile?.id === profileBefore?.id);
    const again = await claimGuest(first.userId, { kind: "phone", phone: newPhone });
    check("a second claim (the other tab) is a no-op that signs in the same user", again.ok && again.userId === first.userId);
    check("the cookie no longer finds a guest", (await guestByToken(first.token)) === null);

    // 3. An existing number: the resume replaces the account's, the sheet's two win, the rest fill gaps only.
    const holderPhone = phone();
    const target = await db.user.create({ data: { email: placeholderEmail(), createdVia: "phone_web", whatsapp: { create: { phone: holderPhone, source: "phone_code", consentAt: new Date(), linkedAt: new Date() } } } });
    users.push(target.id);
    const old = await saveParsedResume(target.id, pdf("old"), { profile: { ...sampleProfile, fullName: "Account Holder", email: `holder-${stamp}@example.org`, currentTitle: "Old Title", skills: ["Cobol"] }, resumeText: "old resume", usedFallback: false });
    check("fixture: the account has a resume", old.ok);
    for (const [key, answer] of [["notice_period", "90"], ["expected_ctc", "10"], ["accept_acknowledgements", "No"], ["employment_type", "Contract"]] as const) {
      await upsert(target.id, { key, question: key, answer, source: "user" });
    }
    const job = await db.job.findFirst({ select: { id: true } });
    if (job) {
      await db.swipe.create({ data: { userId: target.id, jobId: job.id, direction: "right" } });
      await db.application.create({ data: { userId: target.id, jobId: job.id, status: "cancelled", fields: [], pendingQuestions: [] } });
    }
    const second = await guestWithResume("two", { fullName: "Guest Name", currentTitle: "Platform Engineer", skills: ["Go", "Kubernetes"] });
    users.push(second.userId);
    await upsert(second.userId, { key: "notice_period", question: "Notice period", answer: "30", source: "user" });
    await upsert(second.userId, { key: "expected_ctc", question: "Expected CTC", answer: "20", source: "user" });
    await upsert(second.userId, { key: "accept_acknowledgements", question: "Acknowledgements", answer: "Yes", source: "user" });
    await upsert(second.userId, { key: "employment_type", question: "Employment type", answer: "Full-time", source: "default" });
    await upsert(second.userId, { key: "preferred_location", question: "Preferred location", answer: "India", source: "default" });
    const guestKey = `resumes/${second.userId}/resume.pdf`;
    check("fixture: the guest's FileBlob exists", (await db.fileBlob.count({ where: { key: guestKey } })) === 1);
    const claimedOld = await claimGuest(second.userId, { kind: "phone", phone: holderPhone });
    check("an existing number takes the guest's resume", claimedOld.ok && claimedOld.claimed === "existing" && claimedOld.userId === target.id, JSON.stringify(claimedOld));
    const after = await db.profile.findUnique({ where: { userId: target.id } });
    const file = await storage.get(`resumes/${target.id}/resume.pdf`);
    check("the new resume replaced the old (title, skills, file)", after?.currentTitle === "Platform Engineer" && JSON.stringify(after?.skills) === JSON.stringify(["Go", "Kubernetes"]) && file !== null && new TextDecoder().decode(file.bytes).includes("guest-test two"));
    check("the person's details stay the account's", after?.fullName === "Account Holder");
    const answers = new Map((await db.answer.findMany({ where: { userId: target.id } })).map((a) => [a.key, a.answer]));
    check("the sheet's two overwrite the account's", answers.get("notice_period") === "30" && answers.get("expected_ctc") === "20");
    check("the account's own other answers are kept", answers.get("accept_acknowledgements") === "No" && answers.get("employment_type") === "Contract");
    check("the guest's defaults fill keys the account had none for", answers.get("preferred_location") === "India");
    if (job) check("the account's swipes and applications are untouched", (await db.swipe.count({ where: { userId: target.id } })) === 1 && (await db.application.count({ where: { userId: target.id } })) === 1);
    check("the guest and its FileBlob are gone", (await db.user.count({ where: { id: second.userId } })) === 0 && (await db.fileBlob.count({ where: { key: guestKey } })) === 0);

    // 4. The sweep: a guest past its 24 h goes with every row; a claimed user never does.
    const now = new Date();
    const stale = await guestWithResume("three", {}, new Date(now.getTime() - 25 * 3600_000));
    users.push(stale.userId);
    await upsert(stale.userId, { key: "expected_ctc", question: "Expected CTC", answer: "12", source: "user" });
    await db.candidateBrief.create({ data: { userId: stale.userId, brief: {}, fitHash: "x" } });
    await db.rateEvent.create({ data: { key: `guest-up:${stale.userId}` } });
    const fresh = await guestWithResume("four");
    users.push(fresh.userId);
    const staleKey = `resumes/${stale.userId}/resume.pdf`;
    const blobsBefore = await db.fileBlob.count({ where: { key: staleKey } });
    await sweepGuests(now, [stale.userId, fresh.userId, first.userId, target.id]);
    const blobsAfter = await db.fileBlob.count({ where: { key: staleKey } });
    console.log(`FileBlob ${staleKey.replace(stale.userId, "<guest>")}: before ${blobsBefore}, after ${blobsAfter}`);
    const left = await Promise.all([
      db.user.count({ where: { id: stale.userId } }), db.profile.count({ where: { userId: stale.userId } }), db.answer.count({ where: { userId: stale.userId } }),
      db.guestSession.count({ where: { userId: stale.userId } }), db.candidateBrief.count({ where: { userId: stale.userId } }), db.rateEvent.count({ where: { key: `guest-up:${stale.userId}` } }),
    ]);
    check("a guest past 24 h is swept: user, profile, answers, session, brief, rate keys, FileBlob", blobsBefore === 1 && blobsAfter === 0 && left.every((n) => n === 0), JSON.stringify(left));
    check("a guest inside its 24 h stays", (await db.user.count({ where: { id: fresh.userId } })) === 1);
    check("a claimed user is never swept", (await db.user.count({ where: { id: { in: [first.userId, target.id] } } })) === 2);
    check("deleteGuest refuses a claimed user", (await deleteGuest(first.userId)) === "not_guest");
    await sweepGuests(new Date(now.getTime() + 48 * 3600_000), [first.userId, target.id]);
    check("…even long after its day", (await db.user.count({ where: { id: { in: [first.userId, target.id] } } })) === 2);

    // 5. The limits: the sixth upload in an hour from one address, and the 1001st of the day.
    const rules = { perAddressPerHour: 5, perAddressPerDay: 15, perGuest: 3, perDay: 1000, fitJobs: 60, savesPerHour: 30 };
    const results = [];
    for (let i = 0; i < 6; i += 1) results.push(await allowGuestUpload({ ip: "203.0.113.7", guestUserId: null }, { allow: rateLimit, rules, ns }));
    check("five uploads an hour from one address pass, the sixth is refused", results.slice(0, 5).every((r) => r.ok) && !results[5].ok && results[5].error === "rate_limited");
    const noAddress = [];
    for (let i = 0; i < 6; i += 1) noAddress.push(await allowGuestUpload({ ip: null, guestUserId: null }, { allow: rateLimit, rules, ns }));
    check("no address shares one key and is limited too", !noAddress[5].ok);
    await db.rateEvent.deleteMany({ where: { key: `${ns}guest-up-all` } });
    await db.rateEvent.createMany({ data: Array.from({ length: 1000 }, () => ({ key: `${ns}guest-up-all` })) });
    const full = await allowGuestUpload({ ip: "198.51.100.9", guestUserId: null }, { allow: rateLimit, rules, ns });
    check("the 1001st upload of the day is refused (guests_full)", !full.ok && full.error === "guests_full");
    const perGuest = [];
    for (let i = 0; i < 4; i += 1) perGuest.push(await allowGuestUpload({ ip: `192.0.2.${i}`, guestUserId: fresh.userId }, { allow: rateLimit, rules: { ...rules, perDay: 1_000_000 }, ns }));
    check("a guest's fourth upload is refused", perGuest.slice(0, 3).every((r) => r.ok) && !perGuest[3].ok);
  } finally {
    await db.rateEvent.deleteMany({ where: { key: { startsWith: ns } } });
    for (const id of users) {
      if (await db.user.findUnique({ where: { id }, select: { id: true } })) await deleteAccount(id).catch((error) => console.error(`cleanup: ${error instanceof Error ? error.message.slice(0, 80) : "error"}`));
    }
  }
  console.log(failed === 0 ? "PASS guest-test" : `FAIL guest-test (${failed})`);
  await db.$disconnect();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error(error);
  console.log("FAIL guest-test");
  await db.$disconnect();
  process.exit(1);
});
