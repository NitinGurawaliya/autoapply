// Y15 (docs/whatsapp-onboarding/TASKS.md#y15): the onboarding end to end against the local worker (it must run this code with
// WHATSAPP_ENABLED=1 and WHATSAPP_ONBOARDING=1). Each message is put on the `whatsapp-inbound` queue as the webhook puts it,
// so the worker answers as it would a real chat; its replies go to the test number for real. Meta's media download is the
// one step done here instead: the fixture PDF is read by the profile's own pipeline (ingestResume), then `resume_read` goes
// into the user's inbound group, as whatsapp-resume would send it. Checks the profile, the 5 answers with source user, the
// tracks and an outbound card row, and prints the seconds from "hi" to done and to the first card. Ends with `reset`.
// npx tsx scripts/whatsapp-onboard-smoke.ts --phone +91XXXXXXXXXX --pdf path/to/resume.pdf
import { readFile } from "node:fs/promises";
import { db } from "../src/lib/db";
import { enqueueWhatsAppInbound } from "../src/lib/queue";
import { ingestResume } from "../src/modules/profile";
import { normalizePhone, phoneKey, readState, testNumbers, whatsappOnboardingEnabled } from "../src/modules/whatsapp/state";

function arg(name: string) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

async function until<T>(what: string, read: () => Promise<T | null | undefined | false>, timeoutMs = 60_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function main() {
  const phone = normalizePhone(arg("--phone"));
  const pdf = arg("--pdf");
  if (!phone || !pdf) throw new Error("usage: --phone <a number in WHATSAPP_TEST_NUMBERS> --pdf <resume.pdf>");
  if (!testNumbers().includes(phone)) throw new Error("the number must be in WHATSAPP_TEST_NUMBERS (a test profile, mock forms only)");
  if (!whatsappOnboardingEnabled()) throw new Error("WHATSAPP_ENABLED=1 and WHATSAPP_ONBOARDING=1 are needed here and on the worker");
  const bytes = new Uint8Array(await readFile(pdf));
  const group = phoneKey(phone);
  if (await db.whatsAppLink.findUnique({ where: { phone } })) throw new Error("the number is already linked: write reset from it first");

  let n = 0;
  const send = (body: Record<string, unknown>) => enqueueWhatsAppInbound({ wamid: `smoke.${Date.now()}.${(n += 1)}`, from: phone, timestamp: Math.floor(Date.now() / 1000), name: "Smoke Test", ...body }, group);
  const text = (value: string) => send({ kind: "text", text: value });
  const tap = (payload: string, kind: "button" | "list" = "button") => send({ kind, payload, text: payload });
  const link = () => db.whatsAppLink.findUnique({ where: { phone }, select: { userId: true, state: true } });
  const asking = async (step: string | null) => {
    const row = await link();
    return row && readState(row.state)?.onboard?.asking === step ? row : null;
  };

  const started = Date.now();
  await text("Hi");
  await new Promise((resolve) => setTimeout(resolve, 3000));
  await tap("ob:start");
  const { userId } = await until("the account", link);
  check("Get started made the account and the link", Boolean(userId));
  await until("the resume step", () => asking("resume"));

  // The media step done here (see the header): the real reader, then the event whatsapp-resume would send.
  const read = await ingestResume(userId, bytes, { emailLater: true, nameFallback: "Smoke Test", isTest: true });
  check("the fixture resume is read", read.ok === true, read.ok ? "" : read.failure);
  await enqueueWhatsAppInbound({ internal: "resume_read", userId }, group);
  await new Promise((resolve) => setTimeout(resolve, 2000));
  await text("hi");
  await until("Q1", () => asking("notice_period"));
  await tap("ob:notice:30", "list");
  await until("Q2", () => asking("current_ctc"));
  await text("12 LPA");
  await until("Q3", () => asking("expected_ctc"));
  await tap("ob:exp:20");
  const email = await until("Q4", async () => (await asking("email")) ?? (await asking("tracks")));
  if (readState(email.state)?.onboard?.asking === "email") {
    const profile = await db.profile.findUnique({ where: { userId }, select: { email: true } });
    if (profile?.email) await tap("ob:email:yes");
    else await text("smoke.test@example.com");
    await until("Q5", () => asking("tracks"));
  }
  await tap("ob:tracks:ok");
  await until("Q6", () => asking("preferred_location"));
  await tap("ob:loc:india");
  await until("Q7", () => asking("citizenship"));
  await tap("ob:cit:home");
  await until("Q8", () => asking("accept_acknowledgements"));
  const lastTap = new Date();
  await tap("ob:ack:yes");
  const done = await until("the end", async () => {
    const row = await link();
    return row && !readState(row.state)?.onboard ? row : null;
  });
  const doneSeconds = Math.round((Date.now() - started) / 1000);
  check("onboarding ended", Boolean(done));

  const [profile, answers] = await Promise.all([
    db.profile.findUnique({ where: { userId }, select: { tracks: true, isTest: true, resumeKey: true } }),
    db.answer.findMany({ where: { userId, source: "user", key: { in: ["notice_period", "current_ctc", "expected_ctc", "preferred_location", "citizenship", "accept_acknowledgements"] } }, select: { key: true } }),
  ]);
  check("a test profile with the resume", Boolean(profile?.resumeKey) && profile?.isTest === true);
  check("the answers saved with source user (notice, both CTCs, location, citizenship, acknowledgements)", answers.length === 6, `${answers.length}`);
  check("the tracks saved", (profile?.tracks.length ?? 0) > 0);

  const card = await until(
    "the first card",
    () => db.whatsAppMessage.findFirst({ where: { userId, direction: "out", kind: "button", createdAt: { gte: lastTap } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
    4 * 60_000,
  ).catch(() => null);
  const cardSeconds = card ? Math.round((card.createdAt.getTime() - started) / 1000) : null;
  check("an outbound card row", Boolean(card));
  console.log(`seconds: hi to done ${doneSeconds}, hi to first card ${cardSeconds ?? "none"}`);

  await text("reset");
  await until("the reset", async () => !(await link()), 30_000).catch(() => check("reset removed the test user", false));
  console.log(failed ? `FAIL whatsapp-onboard-smoke (${failed})` : "PASS whatsapp-onboard-smoke");
  process.exitCode = failed ? 1 : 0;
}

main()
  .catch((error: unknown) => {
    console.log(`FAIL whatsapp-onboard-smoke: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
