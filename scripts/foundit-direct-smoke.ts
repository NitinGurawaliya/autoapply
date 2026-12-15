// F5 (docs/foundit/TASKS.md#f5): Foundit's apply as Foundit's own requests, end to end on the mock.
//
// npx tsx scripts/foundit-direct-smoke.ts
//   Serves the mock Foundit services (app/mock/foundit/mock.ts: canJobApply, which applies, and jobApply, the step after
//   a 400) on 127.0.0.1 and runs the real runner (runApplication) for a test profile, one flow each:
//     1. instant: sent on Foundit's Apply, its 200 the evidence, seconds and bytes recorded, the rules before the send;
//     2. questions: the screening answered from the user's answers ("yes", the CTC), then sent;
//     3. ask: the date of birth is never guessed: asked, nothing sent;
//     4. profiles: the active profile sent, then applied;
//     5. applied, with no earlier Apply of ours: blocked as the user's own;
//     6. company: Foundit sends it to the company's site: failed, nothing sent;
//     7. incomplete profile: failed with Foundit's reason;
//     8. flaky: the first Apply gets no answer (504) and went through; sent again, DUPLICATE_APPLY, counted as sent once;
//     9. the reply reader and the answer shaper, pure.
//   Its own rows, removed at the end.
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const body = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => resolve(text));
  });

async function main() {
  const { db } = await import("../src/lib/db");
  const { storage } = await import("../src/lib/storage");
  const { upsert } = await import("../src/modules/answers");
  const { runApplication } = await import("../src/modules/apply/runner");
  const { mockFounditApply, mockFounditStep } = await import("../src/app/mock/foundit/mock");
  const { founditAnswer, readFounditReply, FOUNDIT_APPLY_PATH, FOUNDIT_STEP_PATH, MOCK_FOUNDIT_PATH } = await import("../src/modules/apply/sites/founditDirect");

  const sent: Array<{ jobId: string; answers: string[]; profileId?: number }> = [];
  let calls = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const flow = url.searchParams.get("flow") ?? "instant";
    calls += 1;
    let reply: { status: number; json: unknown; record?: { jobId: string; answers: string[]; profileId?: number } } | null = null;
    if (req.method === "GET" && url.pathname === `${MOCK_FOUNDIT_PATH}${FOUNDIT_APPLY_PATH}`) reply = mockFounditApply(url.searchParams.get("jobId") ?? "", flow);
    else if (req.method === "POST" && url.pathname === `${MOCK_FOUNDIT_PATH}${FOUNDIT_STEP_PATH}`) reply = mockFounditStep(JSON.parse((await body(req)) || "{}"), flow);
    if (!reply) {
      res.writeHead(404);
      return res.end();
    }
    if (reply.record) sent.push(reply.record);
    res.writeHead(reply.status, { "Content-Type": reply.json === null ? "text/plain" : "application/json" });
    res.end(reply.json === null ? "Gateway Timeout" : JSON.stringify(reply.json));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  const stamp = Date.now();
  const user = await db.user.create({ data: { email: `foundit-direct-${stamp}@wingman.local` } });
  const company = await db.company.create({ data: { slug: `foundit-direct-${stamp}`, name: "Mock Foundit Co", source: "mock", active: false } });
  let n = 0;
  const appFor = async (flow: string) => {
    n += 1;
    const externalId = `${stamp % 1_000_000}${n}`;
    const job = await db.job.create({ data: { companyId: company.id, source: "mock", externalId, title: "Java Developer", location: "Bengaluru", country: "IN", remoteType: "onsite", description: "Java, Spring Boot. 1-3 years.", applyUrl: `http://127.0.0.1:${port}${MOCK_FOUNDIT_PATH}?job=${externalId}&flow=${flow}`, postedAt: new Date(), fetchedAt: new Date(), raw: {} } });
    return { app: await db.application.create({ data: { userId: user.id, jobId: job.id, status: "queued", fields: [], pendingQuestions: [] } }), externalId };
  };
  const run = async (flow: string) => {
    const { app, externalId } = await appFor(flow);
    await runApplication(app.id);
    const done = await db.application.findUniqueOrThrow({ where: { id: app.id } });
    const events = await db.applicationEvent.findMany({ where: { applicationId: app.id }, orderBy: { createdAt: "asc" } });
    return { done, events, externalId };
  };
  try {
    await db.profile.create({
      data: { userId: user.id, isTest: true, resumeKey: "x", resumeText: "Java developer, Spring Boot", fullName: "Mock Tester", email: user.email, city: "Bengaluru", country: "India", yearsExperience: 2, currentTitle: "Java Developer", tracks: ["backend"], skills: ["Java", "Spring Boot"], experience: [], education: [], rawJson: {} },
    });
    for (const [key, question, answer] of [
      ["willing_to_relocate", "Are you willing to relocate?", "Yes"],
      ["current_ctc", "Current CTC", "12 LPA"],
    ] as const) {
      await upsert(user.id, { key, question, answer, source: "user" });
    }

    const instant = await run("instant");
    check("1. sent on Foundit's Apply", instant.done.status === "submitted" && sent.at(-1)?.jobId === instant.externalId, `${instant.done.status} ${instant.done.error ?? ""}`);
    check("1. the rules ran (start, submit) and the attempt was recorded before the send", ["start", "submit"].every((rule) => instant.events.some((event) => event.type === "rule_check" && event.rule === rule)) && instant.events.findIndex((event) => event.type === "submit_attempt") < instant.events.findIndex((event) => event.type === "submit"));
    check("1. Foundit's 200 is the confirmation", instant.events.some((event) => event.type === "submit" && /Foundit's apply answered 200.*sent directly/.test(event.message)));
    check("1. seconds and bytes recorded", instant.events.some((event) => (event.data as { path?: string } | null)?.path === "foundit_direct"));

    const questions = await run("questions");
    const answered = sent.at(-1);
    const fills = questions.events.filter((event) => event.type === "fill").map((event) => `${(event.data as { key?: string }).key}:${(event.data as { source?: string }).source}`);
    check("2. screening answered and sent", questions.done.status === "submitted" && answered?.jobId === questions.externalId && answered.answers[0] === "yes" && /12/.test(answered.answers[1] ?? ""), `${questions.done.status} ${questions.done.error ?? ""} ${JSON.stringify(answered)}`);
    // A per-job relocation ("to Bengaluru") is guessed from the user's answers and the job (CLAUDE.md, guess and send).
    check("2. each answer with its source (the CTC is the user's own)", fills.length === 2 && fills[1] === "current_ctc:user" && /:(user|matched|derived|guessed)$/.test(fills[0]), fills.join(","));

    const before = sent.length;
    const ask = await run("ask");
    const pending = (ask.done.pendingQuestions as Array<{ label: string }>) ?? [];
    check("3. the date of birth is asked, never guessed; nothing sent", ask.done.status === "needs_input" && pending.some((entry) => /date of birth/i.test(entry.label)) && sent.length === before, `${ask.done.status} ${JSON.stringify(pending)}`);

    const profiles = await run("profiles");
    check("4. the active profile is sent, then applied", profiles.done.status === "submitted" && sent.at(-1)?.profileId === 22, `${profiles.done.status} ${JSON.stringify(sent.at(-1))}`);

    const applied = await run("applied");
    check("5. already applied by the user: blocked", applied.done.status === "blocked" && applied.done.error === "already_applied_on_site", `${applied.done.status} ${applied.done.error}`);

    const company = await run("company");
    check("6. company site: failed, nothing sent", company.done.status === "failed" && /company's own site/.test(company.done.error ?? ""), `${company.done.status} ${company.done.error}`);

    const incomplete = await run("incomplete");
    check("7. incomplete profile: failed with Foundit's reason", incomplete.done.status === "failed" && /UPDATE_RESUME_AND_EMPLOYMENT/.test(incomplete.done.error ?? ""), `${incomplete.done.status} ${incomplete.done.error}`);

    const flakySends = sent.length;
    const flaky = await run("flaky");
    check("8. no answer, then DUPLICATE_APPLY on the resend: counted as sent, sent once", flaky.done.status === "submitted" && sent.length === flakySends + 1, `${flaky.done.status} ${flaky.done.error ?? ""} sends ${sent.length - flakySends}`);

    check("9. a 200 with a profile nudge after it is still sent", readFounditReply(200, { apiResponse: { nextActionRequired: { actionType: "VERIFICATION" } } }).kind === "sent");
    check("9. 401 and BAD_REQUEST with no step read as signed out", readFounditReply(401, {}).kind === "signed_out" && readFounditReply(400, { apiResponse: { errorCode: "BAD_REQUEST" } }).kind === "signed_out");
    check("9. Akamai's HTML refusal is a refusal", readFounditReply(403, null).kind === "refused");
    check("9. answers shaped as Foundit's form takes them", founditAnswer("radio", "Yes, happy to") === "yes" && founditAnswer("radio", "No") === "no" && founditAnswer("radio", "Maybe") === null && (founditAnswer("textbox", "x ".repeat(200)) ?? "").length <= 150);
    console.log(`     ${calls} requests to the mock in all`);
  } finally {
    server.close();
    const shots = await db.applicationEvent.findMany({ where: { application: { userId: user.id }, type: "screenshot" }, select: { message: true } }).catch(() => []);
    for (const shot of shots) await storage.delete(shot.message).catch(() => false);
    await db.user.delete({ where: { id: user.id } }).catch(() => undefined);
    await db.job.deleteMany({ where: { companyId: company.id } });
    await db.company.delete({ where: { id: company.id } }).catch(() => undefined);
    await db.$disconnect();
  }
  console.log(failed === 0 ? "PASS foundit-direct-smoke" : `FAIL foundit-direct-smoke (${failed})`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
