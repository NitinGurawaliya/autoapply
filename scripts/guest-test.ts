// D5a (docs/journey/TDD.md 7): the guest and the claim, against the database with fixtures and no model.
// The cookie finds the guest; the guest is not an Auth.js session (and, with a dev server up, /api/swipes answers 401);
// a claim into a new number makes the guest the account in place; a claim into an existing number replaces its resume,
// keeps its own answers but the sheet's two, leaves its swipes and applications alone and deletes the guest and its file;
// a guest past 24 h is swept with every row gone; a claimed user is never swept; the upload limits refuse.
// Security review (12 Dec): only the sheet's claim intent claims; an IPv6 /64 is one address; one failing guest does
// not stop the sweep; the sweep never deletes an account a claim made meanwhile, nor a guest a claim is moving.
// Guest feed (12 Dec): a guest reads its feed; its skips are kept and carry over on claim; a right swipe or an apply is
// refused server-side; the pending job goes out after the claim through the normal swipe-right path; the limits hold.
// npx tsx scripts/guest-test.ts   (GUEST_TEST_BASE=http://localhost:3000 for the HTTP check)
import { randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { db } from "../src/lib/db";
import nextConfig from "../next.config";
import { guestByToken, guestCookieFrom, requestAddress } from "../src/lib/guest";
import { placeholderEmail } from "../src/lib/placeholder-email";
import { rateLimit } from "../src/lib/rate-limit";
import { storage } from "../src/lib/storage";
import { deleteAccount } from "../src/modules/account";
import { upsert } from "../src/modules/answers";
import { addressForLimits, allowGuestRead, allowGuestUpload, claimGuest, guestSwipe, claimIntentValid, CLAIM_INTENT_SECONDS, createGuest, deleteGuest, GOOGLE_INTENT_SECONDS, googleIntentOk, GUEST_READ_LIMITS, GUEST_UPLOAD_MAX_BYTES, newClaimIntent, sweepGuests, uploadLengthOk } from "../src/modules/guest";
import { SWEEP_FAIL_KEY } from "../src/modules/guest/sweep";
import { sampleProfile } from "../src/modules/profile";
import { saveParsedResume } from "../src/modules/profile/parseResume";
import { guestMatches } from "../src/modules/jobs";
import { swipeRight } from "../src/modules/apply/lifecycle";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail && !ok ? ` (${detail})` : ""}`);
}
const stamp = Date.now();
const ns = `test-guest-${stamp}-`;
const pdf = (tag: string) => new TextEncoder().encode(`%PDF-1.4\n% guest-test ${tag} ${stamp}\n%%EOF`);
// No phone has a number starting with 0 after +91. These were random real-looking ones until 17 Dec: users left by a test
// that was cut off stayed linked, and strangers with those numbers got job alerts on WhatsApp.
const phone = () => `+910${String(randomInt(100_000_000, 999_999_999))}`;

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

    // 6. Review 1: the claim intent (the sheet's token claims only its own guest, within its hour), the cookie, HSTS.
    const secret = `guest-test-secret-${stamp}`;
    const intent = newClaimIntent(fresh.sessionId, secret);
    check("review 1: the intent is valid for its own guest", intent !== null && claimIntentValid(intent, fresh.sessionId, secret));
    check("review 1: …not for another guest", !claimIntentValid(intent, stale.sessionId, secret));
    check("review 1: …not after its hour", !claimIntentValid(intent, fresh.sessionId, secret, Date.now() + (CLAIM_INTENT_SECONDS + 5) * 1000));
    check("review 1: …not tampered with, nor under another key", !claimIntentValid(`${intent}x`, fresh.sessionId, secret) && !claimIntentValid(intent, fresh.sessionId, `${secret}-other`));
    check("review 1: …and none at all without a secret", newClaimIntent(fresh.sessionId, "") === null && !claimIntentValid(intent, fresh.sessionId, ""));
    const jar: Record<string, string> = { wm_guest: "planted-over-http" };
    check("review 1: over HTTPS a plain wm_guest cookie is ignored", guestCookieFrom((name) => jar[name], true) === null);
    jar["__Secure-wm_guest"] = "ours";
    check("review 1: over HTTPS only __Secure-wm_guest counts", guestCookieFrom((name) => jar[name], true) === "ours" && guestCookieFrom((name) => jar[name], false) === "planted-over-http");
    const headerRules = (await nextConfig.headers?.()) ?? [];
    const hsts = headerRules.flatMap((rule) => rule.headers).find((header) => header.key === "Strict-Transport-Security");
    check("review 1: every response carries Strict-Transport-Security", headerRules.some((rule) => rule.source === "/:path*") && /max-age=\d{8,}/.test(hsts?.value ?? ""), hsts?.value);

    // 7. Review 2: IPv6 by its /64; the proxy's headers trusted only on Vercel.
    check("review 2: one /64 is one address, another /64 another", addressForLimits("2001:db8:aa:1::1") === addressForLimits("2001:0db8:00aa:0001:ffff:1:2:3") && addressForLimits("2001:db8:aa:2::1") !== addressForLimits("2001:db8:aa:1::1"));
    check("review 2: IPv4 (and IPv4-mapped) stay whole", addressForLimits("::ffff:203.0.113.9") === "203.0.113.9" && addressForLimits("203.0.113.9") === "203.0.113.9" && addressForLimits("not an ip") === null);
    const walk = [];
    for (let i = 1; i <= 6; i += 1) walk.push(await allowGuestUpload({ ip: `2001:db8:77:5::${i.toString(16)}`, guestUserId: null }, { allow: rateLimit, rules: { ...rules, perDay: 1_000_000 }, ns }));
    check("review 2: six addresses of one /64 share its five an hour", walk.slice(0, 5).every((r) => r.ok) && !walk[5].ok);
    const spoofed = new Request("http://test.invalid/api/guest/resume", { headers: { "x-forwarded-for": "198.51.100.1, 10.0.0.1", "x-real-ip": "198.51.100.2" } });
    const envBefore = { vercel: process.env.VERCEL, trust: process.env.TRUST_PROXY_HEADERS, cloudflare: process.env.BEHIND_CLOUDFLARE };
    delete process.env.VERCEL;
    delete process.env.BEHIND_CLOUDFLARE;
    delete process.env.TRUST_PROXY_HEADERS;
    const offVercel = requestAddress(spoofed);
    process.env.VERCEL = "1";
    const onVercel = requestAddress(spoofed);
    const firstHop = requestAddress(new Request("http://test.invalid/", { headers: { "x-forwarded-for": "198.51.100.1, 10.0.0.1" } }));
    if (envBefore.vercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = envBefore.vercel;
    if (envBefore.trust !== undefined) process.env.TRUST_PROXY_HEADERS = envBefore.trust;
    process.env.BEHIND_CLOUDFLARE = "1";
    const behind = requestAddress(new Request("http://test.invalid/", { headers: { "cf-connecting-ip": "198.51.100.3", "x-forwarded-for": "198.51.100.1", "x-real-ip": "198.51.100.2" } }));
    const unnamed = requestAddress(spoofed);
    if (envBefore.cloudflare === undefined) delete process.env.BEHIND_CLOUDFLARE;
    else process.env.BEHIND_CLOUDFLARE = envBefore.cloudflare;
    check("behind Cloudflare only its own header is the address", behind === "198.51.100.3" && unnamed === null, `${behind} ${unnamed}`);
    check("review 2: off Vercel the client's own headers are not an address", offVercel === null, String(offVercel));
    check("review 2: on Vercel x-real-ip, else the first x-forwarded-for hop", onVercel === "198.51.100.2" && firstHop === "198.51.100.1", `${onVercel} ${firstHop}`);

    // 8. Review 3: the sweep goes on past a guest that fails.
    const bad = await guestWithResume("bad", {}, new Date(now.getTime() - 27 * 3600_000));
    const good = await guestWithResume("good", {}, new Date(now.getTime() - 26 * 3600_000));
    users.push(bad.userId, good.userId);
    const swept = await sweepGuests(now, [bad.userId, good.userId], async (id, opts) => {
      if (id === bad.userId) throw new Error("fixture: this guest fails");
      return deleteGuest(id, opts);
    });
    check("review 3: one failing guest is counted and the next is still deleted", swept.failed === 1 && swept.deleted === 1 && (await db.user.count({ where: { id: good.userId } })) === 0 && (await db.user.count({ where: { id: bad.userId } })) === 1, JSON.stringify(swept));
    const tried: string[] = [];
    await sweepGuests(now, [bad.userId], async (id, opts) => {
      tried.push(id);
      return deleteGuest(id, opts);
    });
    check("re-review 4: a guest that just failed is left out of the next sweeps' batch", tried.length === 0 && (await db.rateEvent.count({ where: { key: `${SWEEP_FAIL_KEY}${bad.userId}` } })) === 1, JSON.stringify(tried));

    // 9. Review 4: a delete racing a claim. The claim holds the row; the delete waits, sees an account and stops.
    const racer = await guestWithResume("race");
    users.push(racer.userId);
    let racing: Promise<string> = Promise.resolve("");
    await db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${racer.userId} FOR UPDATE`;
        racing = deleteGuest(racer.userId);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await tx.user.update({ where: { id: racer.userId }, data: { createdVia: "phone_web" } });
      },
      { timeout: 15_000 },
    );
    const raced = await racing;
    check("review 4: a delete that raced a claim leaves the new account", raced === "not_guest" && (await db.user.count({ where: { id: racer.userId } })) === 1, raced);
    // A guest whose move is running is no guest to a second claim, a cookie, Start over or the sweep.
    const moving = await guestWithResume("moving");
    users.push(moving.userId);
    await db.user.update({ where: { id: moving.userId }, data: { createdVia: "guest_claiming" } });
    const claimMoving = await claimGuest(moving.userId, { kind: "phone", phone: phone() });
    check("review 4: a guest being moved is not claimed again", !claimMoving.ok && claimMoving.error === "no_guest", JSON.stringify(claimMoving));
    check("review 4: …nor found by its cookie, nor deleted", (await guestByToken(moving.token)) === null && (await deleteGuest(moving.userId)) === "not_guest");
    await sweepGuests(new Date(now.getTime() + 24 * 3600_000 + 30 * 60_000), [moving.userId]);
    check("review 4: …nor swept within the hour after its day", (await db.user.count({ where: { id: moving.userId } })) === 1);
    await sweepGuests(new Date(now.getTime() + 26 * 3600_000), [moving.userId]);
    check("review 4: a move stuck past that is swept", (await db.user.count({ where: { id: moving.userId } })) === 0);

    // 10. Review 5: one lock per guest id, whichever way it is claimed; the move outside the transaction, undone on failure.
    const locked = await guestWithResume("locked");
    users.push(locked.userId);
    let claimedAt = 0;
    let claimDone: Promise<unknown> = Promise.resolve();
    const releasedAt = await db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`guest-claim:${locked.userId}`}))`;
        claimDone = claimGuest(locked.userId, { kind: "phone", phone: phone() }).then((result) => {
          claimedAt = Date.now();
          return result;
        });
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return Date.now();
      },
      { timeout: 15_000 },
    );
    const lockedClaim = (await claimDone) as { ok: boolean };
    check("review 5: a claim waits on the guest's own lock key (held by another claim of it)", lockedClaim.ok && claimedAt >= releasedAt, `${claimedAt - releasedAt} ms`);
    const holder = phone();
    const account = await db.user.create({ data: { email: placeholderEmail(), createdVia: "phone_web", whatsapp: { create: { phone: holder, source: "phone_code", consentAt: new Date(), linkedAt: new Date() } } } });
    users.push(account.id);
    const noFile = await guestWithResume("nofile");
    users.push(noFile.userId);
    await db.fileBlob.deleteMany({ where: { key: `resumes/${noFile.userId}/resume.pdf` } });
    const failedMove = await claimGuest(noFile.userId, { kind: "phone", phone: holder });
    const afterFail = await db.user.findUnique({ where: { id: noFile.userId }, select: { createdVia: true, guestSession: { select: { id: true } } } });
    check("review 5: a move that fails leaves the guest a guest, its session kept", !failedMove.ok && afterFail?.createdVia === "guest" && Boolean(afterFail.guestSession), JSON.stringify({ failedMove, afterFail }));

    // 11. Review 6: the upload is refused on its declared length, at 4 MB, before the body is read.
    check("review 6: the cap is 4 MB, under Vercel's 4.5 MB", GUEST_UPLOAD_MAX_BYTES === 4_000_000);
    check("review 6: a 4 MB file's form passes", uploadLengthOk(String(GUEST_UPLOAD_MAX_BYTES + 2_000)));
    check("review 6: 4.5 MB, a missing, zero or malformed length is refused", !uploadLengthOk("4500000") && !uploadLengthOk(null) && !uploadLengthOk("0") && !uploadLengthOk("12abc") && !uploadLengthOk("-5"));

    // 12. Re-review 1: the Google intent is bound to its one flow. The cookie a cancelled flow left behind is not used by
    // another sign-in (which redirects without `c`, or with a value of its own), nor after five minutes, nor for another guest.
    const leftBehind = newClaimIntent(fresh.sessionId, secret, Date.now(), GOOGLE_INTENT_SECONDS);
    check("re-review 1: the flow that set the intent, back at its own redirect, claims", googleIntentOk(leftBehind, leftBehind, fresh.sessionId, secret));
    check("re-review 1: a cancelled flow's cookie is not used by another sign-in (no c, or another c)", !googleIntentOk(leftBehind, null, fresh.sessionId, secret) && !googleIntentOk(leftBehind, newClaimIntent(fresh.sessionId, secret, Date.now() + 1000, GOOGLE_INTENT_SECONDS), fresh.sessionId, secret));
    check("re-review 1: …nor a c with no cookie (already used: single use)", !googleIntentOk(undefined, leftBehind, fresh.sessionId, secret));
    check("re-review 1: …nor after five minutes, nor for another guest", !googleIntentOk(leftBehind, leftBehind, fresh.sessionId, secret, Date.now() + (GOOGLE_INTENT_SECONDS + 5) * 1000) && !googleIntentOk(leftBehind, leftBehind, stale.sessionId, secret));
    const authSource = readFileSync("src/lib/auth.ts", "utf8");
    const claimRoute = readFileSync("src/app/api/guest/claim/route.ts", "utf8");
    check("re-review 1: no Auth.js sign-in event claims a guest; only the flow's redirect does", !/claimGuest|takeClaimIntentCookie/.test(authSource) && /takeClaimIntentCookie\(guest, new URL\(req\.url\)\.searchParams\.get\("c"\)\)/.test(claimRoute));

    // 13. Re-review 2: the guest's reads are limited, per guest and per address; the fallback (it ranks jobs) tightest.
    const reads = [];
    for (let i = 0; i <= GUEST_READ_LIMITS.fallback.perGuest; i += 1) reads.push(await allowGuestRead("fallback", { guestUserId: fresh.userId, ip: `192.0.2.${100 + i}` }, { ns }));
    check(`re-review 2: a guest's fallback is refused after ${GUEST_READ_LIMITS.fallback.perGuest} an hour`, reads.slice(0, -1).every((r) => r.ok) && !reads[reads.length - 1].ok);
    const fromOne = [];
    for (let i = 0; i <= GUEST_READ_LIMITS.fallback.perAddress; i += 1) fromOne.push(await allowGuestRead("fallback", { guestUserId: null, ip: "2001:db8:99:1::1" }, { ns }));
    check(`re-review 2: one address's fallbacks are refused after ${GUEST_READ_LIMITS.fallback.perAddress} an hour`, fromOne.slice(0, -1).every((r) => r.ok) && !fromOne[fromOne.length - 1].ok);
    const profileReads = [];
    for (let i = 0; i <= GUEST_READ_LIMITS.profile.perGuest; i += 1) profileReads.push(await allowGuestRead("profile", { guestUserId: stale.userId, ip: null }, { ns, allow: async (key, max, seconds) => (key.includes("-ip:") ? { ok: true, retryAfterSeconds: 0 } : rateLimit(key, max, seconds)) }));
    check(`re-review 2: GET profile is refused after ${GUEST_READ_LIMITS.profile.perGuest} an hour`, profileReads.slice(0, -1).every((r) => r.ok) && !profileReads[profileReads.length - 1].ok);
    const deletes = [];
    for (let i = 0; i <= GUEST_READ_LIMITS.delete.perAddress; i += 1) deletes.push(await allowGuestRead("delete", { guestUserId: null, ip: "198.51.100.77" }, { ns }));
    check(`re-review 2: DELETE with no guest counts its address, refused after ${GUEST_READ_LIMITS.delete.perAddress}`, deletes.slice(0, -1).every((r) => r.ok) && !deletes[deletes.length - 1].ok);
    const routes = ["src/app/api/guest/matches/route.ts", "src/app/api/guest/profile/route.ts", "src/app/api/guest/route.ts"].map((file) => readFileSync(file, "utf8"));
    check("re-review 2: matches (both kinds), GET profile and DELETE call the limit", /allowGuestRead\(fallback \? "fallback" : "matches"/.test(routes[0]) && /allowGuestRead\("profile"/.test(routes[1]) && /allowGuestRead\("delete"/.test(routes[2]));

    // 14. Re-review 3: a move whose resume save fails leaves the account's resume as it was.
    const keeper = phone();
    const kept = await db.user.create({ data: { email: placeholderEmail(), createdVia: "phone_web", whatsapp: { create: { phone: keeper, source: "phone_code", consentAt: new Date(), linkedAt: new Date() } } } });
    users.push(kept.id);
    await saveParsedResume(kept.id, pdf("kept"), { profile: { ...sampleProfile, fullName: "Kept Holder", email: `kept-${stamp}@example.org`, currentTitle: "Kept Title", skills: ["Fortran"] }, resumeText: "kept resume", usedFallback: false });
    const mover = await guestWithResume("mover", { currentTitle: "Mover Title", skills: ["Rust"] });
    users.push(mover.userId);
    const brokenSave = await claimGuest(mover.userId, { kind: "phone", phone: keeper }, new Date(), { saveResume: async () => ({ ok: false, failure: "read_failed" }) as never });
    const keptProfile = await db.profile.findUnique({ where: { userId: kept.id }, select: { currentTitle: true } });
    const keptFile = await storage.get(`resumes/${kept.id}/resume.pdf`);
    const moverAfter = await db.user.findUnique({ where: { id: mover.userId }, select: { createdVia: true, guestSession: { select: { id: true } } } });
    check("re-review 3: a failed resume save leaves the account's resume (profile and file)", !brokenSave.ok && keptProfile?.currentTitle === "Kept Title" && keptFile !== null && new TextDecoder().decode(keptFile.bytes).includes("guest-test kept"), JSON.stringify({ brokenSave, keptProfile }));
    check("re-review 3: …and the guest a guest, to retry", moverAfter?.createdVia === "guest" && Boolean(moverAfter.guestSession));
    // The order itself: a write that fails part-way (an answer) comes before the resume, so the resume is still the account's.
    await upsert(mover.userId, { key: "notice_period", question: "Notice period", answer: "15", source: "user" });
    const brokenAnswers = await claimGuest(mover.userId, { kind: "phone", phone: keeper }, new Date(), { upsertAnswer: async () => { throw new Error("fixture: an answer write fails"); } });
    const afterAnswers = await db.profile.findUnique({ where: { userId: kept.id }, select: { currentTitle: true } });
    check("re-review 3: a move failing part-way (in the answers) has not touched the account's resume yet", !brokenAnswers.ok && afterAnswers?.currentTitle === "Kept Title", JSON.stringify({ brokenAnswers, afterAnswers }));
    const retried = await claimGuest(mover.userId, { kind: "phone", phone: keeper });
    const movedProfile = await db.profile.findUnique({ where: { userId: kept.id }, select: { currentTitle: true } });
    check("re-review 3: the retry finishes the move", retried.ok && movedProfile?.currentTitle === "Mover Title", JSON.stringify(retried));

    // 15. The guest feed (owner, 12 Dec): the real deck for a guest.
    const browsing = await guestWithResume("feed");
    users.push(browsing.userId);
    const feed = await guestMatches(browsing.userId, true);
    check("guest feed: a guest reads its feed (the deck's cards)", Boolean(feed && feed.jobs.length >= 3), String(feed?.jobs.length));
    const [skipJob, keepJob, pendingJob] = feed?.jobs ?? [];
    if (skipJob && keepJob && pendingJob) {
      const skipped = await guestSwipe(browsing.userId, skipJob.id, "left");
      const twice = await guestSwipe(browsing.userId, skipJob.id, "left");
      const after = await guestMatches(browsing.userId, true);
      check("guest feed: a skip is kept on the guest and leaves the feed", skipped.ok && !twice.ok && twice.error === "already_swiped" && !after?.jobs.some((job) => job.id === skipJob.id), JSON.stringify({ skipped, twice }));

      const right = await guestSwipe(browsing.userId, pendingJob.id, "right");
      const rows = await Promise.all([db.swipe.count({ where: { userId: browsing.userId, jobId: pendingJob.id } }), db.application.count({ where: { userId: browsing.userId } })]);
      check("guest feed: a guest's right swipe is refused, nothing saved, no application", !right.ok && right.error === "sign_in_required" && rows[0] === 0 && rows[1] === 0, JSON.stringify({ right, rows }));
      const guestRoute = readFileSync("src/app/api/guest/swipes/route.ts", "utf8");
      const guestModule = readFileSync("src/modules/guest/swipes.ts", "utf8");
      const applicationPage = readFileSync("src/app/(app)/applications/[id]/page.tsx", "utf8");
      check(
        "guest feed: no guest route reaches the apply path; a guest gets /feed and /applications only, nothing under them",
        !/swipeRight|modules\/apply/.test(guestRoute + guestModule) &&
          /direction === "right"\) return NextResponse\.json\(\{ error: "sign_in_required" \}, \{ status: 403 \}\)/.test(guestRoute) &&
          /if \(!user\) redirect\("\/sign-in"\)/.test(applicationPage),
      );

      // Claimed into a new number: the guest is the account, so its skips are the account's.
      const feedPhone = phone();
      const claimedFeed = await claimGuest(browsing.userId, { kind: "phone", phone: feedPhone });
      check("guest feed: skips carry over on claim (new number)", claimedFeed.ok && (await db.swipe.count({ where: { userId: browsing.userId, jobId: skipJob.id, direction: "left" } })) === 1);
      // "Two things, once", then Send it: the normal swipe-right path (governance and all), for the account. No real
      // queue: a stand-in enqueue, so nothing goes to the worker.
      let queued = "";
      const sent = await swipeRight(claimedFeed.ok ? claimedFeed.userId : browsing.userId, pendingJob.id, async (applicationId) => {
        queued = applicationId;
        return `guest-test-${stamp}`;
      });
      const application = sent.ok ? await db.application.findUnique({ where: { id: sent.applicationId }, select: { userId: true, jobId: true } }) : null;
      check(
        "guest feed: after the claim the pending job is applied through the normal swipe-right path",
        sent.ok && queued === sent.applicationId && application?.userId === browsing.userId && application.jobId === pendingJob.id,
        JSON.stringify(sent),
      );

      // Claimed into an existing number: the guest's skips are copied; the account's own swipe on the same job stays.
      const mover2 = await guestWithResume("feed-move");
      users.push(mover2.userId);
      const holder2Phone = phone();
      const holder2 = await db.user.create({ data: { email: placeholderEmail(), createdVia: "phone_web", whatsapp: { create: { phone: holder2Phone, source: "phone_code", consentAt: new Date(), linkedAt: new Date() } } } });
      users.push(holder2.id);
      await saveParsedResume(holder2.id, pdf("holder2"), { profile: { ...sampleProfile, email: `holder2-${stamp}@example.org` }, resumeText: "holder2", usedFallback: false });
      await db.swipe.create({ data: { userId: holder2.id, jobId: keepJob.id, direction: "right" } });
      await guestSwipe(mover2.userId, skipJob.id, "left");
      await guestSwipe(mover2.userId, keepJob.id, "left");
      const moved2 = await claimGuest(mover2.userId, { kind: "phone", phone: holder2Phone });
      const holderSwipes = await db.swipe.findMany({ where: { userId: holder2.id }, select: { jobId: true, direction: true } });
      check(
        "guest feed: skips carry over on claim (existing number), the account's own swipe kept",
        moved2.ok && holderSwipes.some((row) => row.jobId === skipJob.id && row.direction === "left") && holderSwipes.some((row) => row.jobId === keepJob.id && row.direction === "right") && holderSwipes.length === 2,
        JSON.stringify({ moved2, holderSwipes }),
      );
    } else {
      check("guest feed: enough open jobs for the guest feed checks", false, String(feed?.jobs.length));
    }

    // The guest feed's limits (skips and the posting beside the card), counted as rateLimit does, in memory.
    const counts = new Map<string, number>();
    const memory = async (key: string, max: number) => {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return n > max ? { ok: false as const, retryAfterSeconds: 60 } : { ok: true as const, retryAfterSeconds: 0 };
    };
    const skips = [];
    for (let i = 0; i <= GUEST_READ_LIMITS.swipe.perGuest; i++) skips.push(await allowGuestRead("swipe", { guestUserId: "g-feed", ip: null }, { allow: memory, ns }));
    check(`guest feed: a guest's skips are refused after ${GUEST_READ_LIMITS.swipe.perGuest} an hour`, skips.slice(0, -1).every((r) => r.ok) && !skips[skips.length - 1].ok);
    const abouts = [];
    for (let i = 0; i <= GUEST_READ_LIMITS.about.perAddress; i++) abouts.push(await allowGuestRead("about", { guestUserId: `g-about-${i}`, ip: "203.0.113.9" }, { allow: memory, ns }));
    check(`guest feed: one address's postings are refused after ${GUEST_READ_LIMITS.about.perAddress} an hour`, abouts.slice(0, -1).every((r) => r.ok) && !abouts[abouts.length - 1].ok);
    const aboutAction = readFileSync("src/app/(app)/feed/job-about.ts", "utf8");
    const guestSwipesRoute = readFileSync("src/app/api/guest/swipes/route.ts", "utf8");
    check(
      "guest feed: the skip route and the posting call their limits; the cards come from the limited matches route",
      /allowGuestRead\("swipe"/.test(guestSwipesRoute) && /allowGuestRead\("about"/.test(aboutAction) && /sameOrigin\(req\)/.test(guestSwipesRoute) && /\/api\/guest\/matches/.test(readFileSync("src/app/(app)/feed/guest-feed.tsx", "utf8")),
    );

    // Over HTTP, with a dev server: the same refusals at the routes and the pages.
    if (base && feed?.jobs[0]) {
      const live = await guestWithResume("http");
      users.push(live.userId);
      const cookie = `wm_guest=${live.token}`;
      const post = (path: string, body: unknown, origin?: string) =>
        fetch(`${base}${path}`, { method: "POST", redirect: "manual", headers: { "Content-Type": "application/json", Cookie: cookie, ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify(body) });
      const get = (path: string) => fetch(`${base}${path}`, { redirect: "manual", headers: { Cookie: cookie } });
      const job = feed.jobs[0].id;
      const statuses = {
        matches: (await get("/api/guest/matches?fallback=1")).status,
        right: (await post("/api/guest/swipes", { jobId: job, direction: "right" })).status,
        swipes: (await post("/api/swipes", { jobId: job, direction: "right" })).status,
        foreign: (await post("/api/guest/swipes", { jobId: job, direction: "left" }, "https://evil.example")).status,
        left: (await post("/api/guest/swipes", { jobId: job, direction: "left" })).status,
        again: (await post("/api/guest/swipes", { jobId: job, direction: "left" })).status,
        feedPage: (await get("/feed")).status,
        appsPage: (await get("/applications")).status,
        appPage: (await get("/applications/anything")).status,
        account: (await get("/account")).status,
        answers: (await get("/answers")).status,
        pro: (await get("/pro")).status,
      };
      check("guest feed (HTTP): the guest reads its feed; right is 403, /api/swipes 401, another site's Origin 403; Skip saved once", statuses.matches === 200 && statuses.right === 403 && statuses.swipes === 401 && statuses.foreign === 403 && statuses.left === 200 && statuses.again === 409, JSON.stringify(statuses));
      check("guest feed (HTTP): /feed and /applications open; an application, Account, Answers and Pro redirect", statuses.feedPage === 200 && statuses.appsPage === 200 && [statuses.appPage, statuses.account, statuses.answers, statuses.pro].every((code) => code === 307), JSON.stringify(statuses));
    } else {
      console.log("skip guest feed HTTP checks (no GUEST_TEST_BASE)");
    }
  } finally {
    await db.rateEvent.deleteMany({ where: { key: { startsWith: ns } } });
    await db.rateEvent.deleteMany({ where: { key: { in: users.map((id) => `${SWEEP_FAIL_KEY}${id}`) } } });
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
