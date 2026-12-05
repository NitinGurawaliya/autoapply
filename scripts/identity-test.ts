// Y10 (docs/whatsapp-onboarding/TDD.md 4.3, 4.8): a user made from a phone number. 1) The placeholder email: in the
// reserved .invalid domain, random, recognised everywhere. 2) Against the database: Get started makes a User with
// createdVia whatsapp and a placeholder email, and the link (source chat, consentAt, the window open); a second user for
// the same number is refused; a number in WHATSAPP_TEST_NUMBERS makes a test user; the test reset deletes only a
// phone-made user. 3) The runner's rule profile_email_missing: an empty or placeholder email blocks before a browser
// opens and writes a block event. Synthetic numbers (+1 555 ...), throwaway users removed at the end.
// npx tsx scripts/identity-test.ts
import { db } from "../src/lib/db";
import { isPlaceholderEmail, placeholderEmail } from "../src/lib/placeholder-email";
import { deleteAccount } from "../src/modules/account";
import { check as governanceCheck } from "../src/modules/governance";
import { createPhoneUser, deletePhoneUser, phoneUserIsTest } from "../src/modules/whatsapp/identity";
import { prismaIdentityStore } from "../src/modules/whatsapp/store";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const fakeNumber = () => `+1555${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;

async function main() {
  // 1. The placeholder email.
  const a = placeholderEmail();
  const b = placeholderEmail();
  check("a placeholder is in users.swipeapply.invalid", /^phone-[0-9a-f-]{36}@users\.swipeapply\.invalid$/.test(a), a);
  check("two placeholders differ (random, nothing from the number)", a !== b);
  check("a placeholder is recognised, any case", isPlaceholderEmail(a) && isPlaceholderEmail(a.toUpperCase()));
  check("a real email, an empty one and null are not placeholders", !isPlaceholderEmail("asha@gmail.com") && !isPlaceholderEmail("") && !isPlaceholderEmail(null));

  // 2. Phone users against the database.
  const made: string[] = [];
  const phone = fakeNumber();
  const testPhone = fakeNumber();
  const before = process.env.WHATSAPP_TEST_NUMBERS;
  process.env.WHATSAPP_TEST_NUMBERS = [before, testPhone].filter(Boolean).join(",");
  const google = await db.user.create({ data: { email: `identity-test-${Date.now()}@swipeapply.local`, name: "Google Person" } });
  made.push(google.id);
  try {
    const now = new Date();
    const first = await createPhoneUser({ phone, name: "Asha", source: "chat", now }, prismaIdentityStore);
    check("Get started makes a user", first.ok, JSON.stringify(first));
    if (first.ok) {
      made.push(first.userId);
      const user = await db.user.findUniqueOrThrow({ where: { id: first.userId } });
      const link = await db.whatsAppLink.findUniqueOrThrow({ where: { userId: first.userId } });
      check("the user is createdVia whatsapp with a placeholder email and the WhatsApp name", user.createdVia === "whatsapp" && isPlaceholderEmail(user.email) && user.name === "Asha", `${user.createdVia} ${user.name}`);
      check("the link has the number, source chat, consentAt and an open window", link.phone === phone && link.source === "chat" && link.consentAt?.getTime() === now.getTime() && link.lastInboundAt?.getTime() === now.getTime());
      check("no profile yet (the resume makes it)", (await db.profile.count({ where: { userId: first.userId } })) === 0);
      check("an ordinary number is not a test user", (await phoneUserIsTest(first.userId, prismaIdentityStore)) === false);
    }
    const second = await createPhoneUser({ phone, name: "Someone Else", source: "chat", now }, prismaIdentityStore);
    check("a second user for the same number is refused", !second.ok && second.reason === "number_in_use", JSON.stringify(second));

    const web = await createPhoneUser({ phone: testPhone, name: null, source: "phone_code", now }, prismaIdentityStore);
    check("a web code for a new number makes a phone_web user", web.ok);
    if (web.ok) {
      made.push(web.userId);
      const user = await db.user.findUniqueOrThrow({ where: { id: web.userId } });
      const link = await db.whatsAppLink.findUniqueOrThrow({ where: { userId: web.userId } });
      check("its user is createdVia phone_web and its link source phone_code, the window not opened", user.createdVia === "phone_web" && link.source === "phone_code" && link.lastInboundAt === null);
      check("a number in WHATSAPP_TEST_NUMBERS is a test user", (await phoneUserIsTest(web.userId, prismaIdentityStore)) === true);
    }
    check("a Google user is never a test user by number", (await phoneUserIsTest(google.id, prismaIdentityStore)) === false);

    const refusedReset = await deletePhoneUser(google.id, prismaIdentityStore);
    check("the test reset refuses a createdVia google user", refusedReset === "not_phone_user" && (await db.user.count({ where: { id: google.id } })) === 1);
    if (web.ok) {
      const reset = await deletePhoneUser(web.userId, prismaIdentityStore);
      check("the test reset deletes a phone-made user and its link", reset === "deleted" && (await db.user.count({ where: { id: web.userId } })) === 0 && (await db.whatsAppLink.count({ where: { phone: testPhone } })) === 0);
    }

    // 3. profile_email_missing, on a throwaway application.
    const job = await db.job.findFirst({ select: { id: true } });
    if (!job) {
      check("a job exists to hang a throwaway application on", false);
    } else {
      const application = await db.application.create({ data: { userId: google.id, jobId: job.id, status: "queued", fields: [], pendingQuestions: [] } });
      const empty = await governanceCheck("start", { applicationId: application.id, profileExists: true, profileEmail: "" });
      const placeholder = await governanceCheck("submit", { applicationId: application.id, profileEmail: placeholderEmail() });
      const real = await governanceCheck("start", { applicationId: application.id, profileExists: true, profileEmail: "asha@gmail.com" });
      const blocks = await db.applicationEvent.count({ where: { applicationId: application.id, type: "block", rule: "profile_email_missing" } });
      check("an empty email blocks the start with profile_email_missing", !empty.ok && empty.rule === "profile_email_missing");
      check("a placeholder email blocks the submit with profile_email_missing", !placeholder.ok && placeholder.rule === "profile_email_missing");
      check("a real email passes", real.ok);
      check("each block wrote a block event", blocks === 2, `${blocks}`);
    }
  } finally {
    process.env.WHATSAPP_TEST_NUMBERS = before;
    for (const id of made) {
      if (await db.user.count({ where: { id } })) await deleteAccount(id);
    }
  }

  console.log(failed ? `FAIL identity (${failed})` : "PASS identity");
  process.exit(failed ? 1 : 0);
}

main().finally(() => db.$disconnect());
