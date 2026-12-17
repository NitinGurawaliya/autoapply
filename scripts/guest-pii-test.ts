// D5a (docs/journey/TDD.md 4.9, 7): the upload, the claim (new number, existing number, a refused one) and the sweep run
// with a fixture resume, and every log line they print is captured: none may hold the fixture's name, email, phone, city
// or the numbers used. No model (the fixture is saved as if read).
// npx tsx scripts/guest-pii-test.ts
import { randomInt } from "node:crypto";
import { db } from "../src/lib/db";
import { placeholderEmail } from "../src/lib/placeholder-email";
import { deleteAccount } from "../src/modules/account";
import { upsert } from "../src/modules/answers";
import { allowGuestUpload, claimGuest, createGuest, deleteGuest, sweepGuests } from "../src/modules/guest";
import { sampleProfile } from "../src/modules/profile";
import { saveParsedResume } from "../src/modules/profile/parseResume";
import { handleGuestSweep } from "../src/worker/handlers/guest";

const stamp = Date.now();
const FIXTURE = { fullName: "Zephyrine Quillfeather", email: `zq.fixture.${stamp}@example.org`, phone: "+91 98765 01234", city: "Tirunelveli" };
// Numbers no phone has (scripts/guest-test.ts): a user left behind must not be someone's WhatsApp.
const numbers = [`+910${randomInt(100_000_000, 999_999_999)}`, `+910${randomInt(100_000_000, 999_999_999)}`];
const secrets = [FIXTURE.fullName, "Quillfeather", FIXTURE.email, FIXTURE.phone, "9876501234", FIXTURE.city, ...numbers, ...numbers.map((n) => n.slice(3))];

const captured: string[] = [];
const methods = ["log", "info", "warn", "error", "debug"] as const;
const originals = Object.fromEntries(methods.map((m) => [m, console[m]])) as Record<(typeof methods)[number], (...args: unknown[]) => void>;
const writeOut = process.stdout.write.bind(process.stdout);
const writeErr = process.stderr.write.bind(process.stderr);
function capture() {
  for (const m of methods) console[m] = (...args: unknown[]) => void captured.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  process.stdout.write = ((chunk: unknown) => (captured.push(String(chunk)), true)) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown) => (captured.push(String(chunk)), true)) as typeof process.stderr.write;
}
function release() {
  for (const m of methods) console[m] = originals[m];
  process.stdout.write = writeOut;
  process.stderr.write = writeErr;
}

async function fixtureGuest(tag: string, now?: Date) {
  const made = await createGuest({ addressKey: null, now });
  const bytes = new TextEncoder().encode(`%PDF-1.4\n% ${FIXTURE.fullName} ${tag}\n%%EOF`);
  const saved = await saveParsedResume(made.userId, bytes, { profile: { ...sampleProfile, ...FIXTURE }, resumeText: `${FIXTURE.fullName} ${FIXTURE.email} ${FIXTURE.phone} ${FIXTURE.city}`, usedFallback: false });
  if (!saved.ok) throw new Error(`fixture not saved: ${saved.failure}`);
  await upsert(made.userId, { key: "expected_ctc", question: "Expected CTC", answer: "18", source: "user" });
  return made.userId;
}

async function main() {
  const users: string[] = [];
  let ran = 0;
  capture();
  try {
    await allowGuestUpload({ ip: "203.0.113.50", guestUserId: null }, { ns: `test-pii-${stamp}-` });
    const a = await fixtureGuest("a");
    users.push(a);
    ran += (await claimGuest(a, { kind: "phone", phone: numbers[0] })).ok ? 1 : 0;
    const holder = await db.user.create({ data: { email: placeholderEmail(), createdVia: "phone_web", whatsapp: { create: { phone: numbers[1], source: "phone_code", consentAt: new Date(), linkedAt: new Date() } } } });
    users.push(holder.id);
    const b = await fixtureGuest("b");
    users.push(b);
    ran += (await claimGuest(b, { kind: "phone", phone: numbers[1] })).ok ? 1 : 0;
    // A refused claim: a test profile takes no ordinary guest.
    await db.profile.updateMany({ where: { userId: holder.id }, data: { isTest: true } });
    const c = await fixtureGuest("c");
    users.push(c);
    ran += (await claimGuest(c, { kind: "phone", phone: numbers[1] })).ok ? 0 : 1;
    const d = await fixtureGuest("d", new Date(Date.now() - 25 * 3600_000));
    users.push(d);
    await sweepGuests(new Date(), [d]);
    await handleGuestSweep();
    await deleteGuest(c);
    ran += 1;
  } finally {
    release();
    await db.rateEvent.deleteMany({ where: { key: { startsWith: `test-pii-${stamp}-` } } });
    for (const id of users) if (await db.user.findUnique({ where: { id }, select: { id: true } })) await deleteAccount(id).catch(() => undefined);
  }
  const leaks = captured.filter((line) => secrets.some((secret) => line.includes(secret)));
  console.log(`${captured.length} log lines captured over ${ran}/4 flows (upload, claim new, claim existing, refused claim, sweep)`);
  for (const line of captured) console.log(`  | ${line.trim().slice(0, 140)}`);
  const ok = ran === 4 && leaks.length === 0;
  if (leaks.length) console.log(`leaked: ${leaks.length} line(s)`);
  console.log(ok ? "PASS guest-pii-test" : "FAIL guest-pii-test");
  await db.$disconnect();
  process.exit(ok ? 0 : 1);
}

main().catch(async (error) => {
  release();
  console.error(error);
  console.log("FAIL guest-pii-test");
  await db.$disconnect();
  process.exit(1);
});
