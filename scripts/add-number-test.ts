// Y12 (docs/whatsapp-onboarding/TDD.md 4.5 S4, 6): a Google user adds their WhatsApp number with a code. Against the
// database: the number is linked with source phone_code and consentAt, and opens no 24-hour window; a number another
// account holds is refused (number_in_use) before a code is sent and again at verify; a test profile needs a test number;
// a code made for another user never links; the number then signs in to the same account (userForVerifiedPhone); and a
// user who signs in with the number can't unlink it (numberIsAccount), while a Join-linked Google user still can.
// Synthetic numbers (+1 555 ...), throwaway users removed at the end. npx tsx scripts/add-number-test.ts
import { db } from "../src/lib/db";
import { deleteAccount } from "../src/modules/account";
import { addNumber, createPhoneUser, numberIsAccount } from "../src/modules/whatsapp/identity";
import { linkNumberWithCode } from "../src/modules/whatsapp/phone-code";
import { prismaAddNumberDeps, prismaIdentityStore } from "../src/modules/whatsapp/store";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}
const fakeNumber = () => `+1555${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;

async function main() {
  const made: string[] = [];
  const before = process.env.WHATSAPP_TEST_NUMBERS;
  const testPhone = fakeNumber();
  process.env.WHATSAPP_TEST_NUMBERS = [before, testPhone].filter(Boolean).join(",");
  const stamp = Date.now();
  const google = await db.user.create({ data: { email: `add-number-a-${stamp}@swipeapply.local`, name: "Google A" } });
  const joined = await db.user.create({ data: { email: `add-number-b-${stamp}@swipeapply.local`, name: "Google B" } });
  const tester = await db.user.create({ data: { email: `add-number-c-${stamp}@swipeapply.local`, name: "Tester", profile: { create: { fullName: "Tester", email: "tester@example.test", isTest: true, resumeKey: "resumes/none/resume.pdf", resumeText: "", skills: [], experience: [], education: [], rawJson: {} } } } });
  made.push(google.id, joined.id, tester.id);
  try {
    const now = new Date();
    const phone = fakeNumber();
    const added = await addNumber(google.id, phone, prismaAddNumberDeps, now);
    const link = await db.whatsAppLink.findUnique({ where: { userId: google.id } });
    check("a Google user adds a number", added.ok && link?.phone === phone, JSON.stringify(added));
    check("the link is source phone_code with consentAt, and opens no window", link?.source === "phone_code" && link.consentAt?.getTime() === now.getTime() && link.lastInboundAt === null);
    const again = await addNumber(google.id, phone, prismaAddNumberDeps, now);
    check("adding the same number again is fine", again.ok);

    const taken = await addNumber(joined.id, phone, prismaAddNumberDeps, now);
    check("a number another account holds is number_in_use", !taken.ok && taken.reason === "number_in_use", JSON.stringify(taken));
    const phoneMade = await createPhoneUser({ phone: fakeNumber(), name: "Chat user", source: "chat" }, prismaIdentityStore);
    if (phoneMade.ok) made.push(phoneMade.userId);
    const chatPhone = phoneMade.ok ? (await db.whatsAppLink.findUniqueOrThrow({ where: { userId: phoneMade.userId } })).phone : "";
    const phoneAccount = await addNumber(joined.id, chatPhone, prismaAddNumberDeps, now);
    check("a phone-made account's number is number_in_use too (joined by hand, never merged)", !phoneAccount.ok && phoneAccount.reason === "number_in_use");

    const plain = await addNumber(tester.id, fakeNumber(), prismaAddNumberDeps, now);
    check("a test profile with an ordinary number is test_number", !plain.ok && plain.reason === "test_number");
    const testOk = await addNumber(tester.id, testPhone, prismaAddNumberDeps, now);
    check("a test profile with a test number is linked", testOk.ok);
    check("a bad number is invalid_number", (await addNumber(google.id, "12", prismaAddNumberDeps, now)).ok === false);

    // The code step, with the code check stubbed: only a code made for this user links.
    const otherPhone = fakeNumber();
    const forOther = await linkNumberWithCode(joined.id, otherPhone, "123456", { verify: async () => ({ ok: true, phone: otherPhone, userId: google.id }), addNumber: (userId, number) => addNumber(userId, number, prismaAddNumberDeps) });
    check("a code made for another user never links", !forOther.ok && forOther.error === "expired" && (await db.whatsAppLink.count({ where: { phone: otherPhone } })) === 0);
    const wrong = await linkNumberWithCode(joined.id, otherPhone, "000000", { verify: async () => ({ ok: false, error: "wrong", triesLeft: 4 }), addNumber: (userId, number) => addNumber(userId, number, prismaAddNumberDeps) });
    check("a wrong code passes its tries left through", !wrong.ok && wrong.error === "wrong" && wrong.triesLeft === 4);
    const right = await linkNumberWithCode(joined.id, otherPhone, "123456", { verify: async () => ({ ok: true, phone: otherPhone, userId: joined.id }), addNumber: (userId, number) => addNumber(userId, number, prismaAddNumberDeps) });
    check("the right code links the number to the signed-in user", right.ok && (await db.whatsAppLink.findUnique({ where: { userId: joined.id } }))?.phone === otherPhone);

    // The number now signs in to the same account.
    const { userForVerifiedPhone } = await import("../src/modules/whatsapp");
    const signedIn = await userForVerifiedPhone(phone);
    check("the added number signs in to the same user id", signedIn?.userId === google.id && signedIn.created === false);

    // Who may unlink.
    await db.whatsAppLink.update({ where: { userId: joined.id }, data: { source: "join" } });
    check("a Google user who added the number with a code signs in with it: no unlink", (await numberIsAccount(google.id, prismaIdentityStore)) === true);
    check("a phone-made user: no unlink", phoneMade.ok && (await numberIsAccount(phoneMade.userId, prismaIdentityStore)) === true);
    check("a Google user linked by Join can still unlink", (await numberIsAccount(joined.id, prismaIdentityStore)) === false);
  } finally {
    process.env.WHATSAPP_TEST_NUMBERS = before;
    for (const id of made) if (await db.user.count({ where: { id } })) await deleteAccount(id);
  }
  console.log(failed ? `FAIL add-number (${failed})` : "PASS add-number");
  process.exit(failed ? 1 : 0);
}

main().finally(() => db.$disconnect());
