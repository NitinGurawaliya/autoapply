// K30 (docs/naukri/TASKS.md#k30): Naukri's apply as Naukri's own requests (NAUKRI_DIRECT_APPLY=1), end to end on the mock.
//
// npx tsx scripts/naukri-direct-smoke.ts
//   Serves the mock Naukri page and its two services (app/mock/naukri/mock.ts: the page's own exchange, and Naukri's
//   JSON flow for the direct path) on 127.0.0.1, switches the direct path on, and runs the real runner
//   (runApplication) for a test profile:
//     1. three questions (?flow=chat): answered from the user's answers through the bot's JSON, the apply sent with the
//        chat's data, no page opened, Naukri's reply as the evidence, seconds and bytes recorded;
//     2. no questions (?flow=instant): sent on the first request;
//     3. already applied (?flow=applied), with no earlier send of ours: blocked as the user's own apply;
//     4. the date of birth (?flow=questions, its fourth question): read only on the page, so the run goes to the window,
//        which asks for it (never guessed), the browser's run as before;
//     5. with the switch off: the window, as today.
//   Its own rows, removed at the end.
process.env.ENABLE_NAUKRI = "1";
process.env.ENABLE_NAUKRI_APPLY = "1";
process.env.NAUKRI_DIRECT_APPLY = "1";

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
  const { APPLY_PATH, mockApplyReply, mockDirectApply, mockDirectRespond, mockNaukriHtml, mockRespondReply, MOCK_NAUKRI_PATH, RESPOND_PATH } = await import("../src/app/mock/naukri/mock");

  const sent: { path: string; answers: string[] }[] = [];
  let pageViews = 0;
  let directCalls = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.method === "GET" && url.pathname === MOCK_NAUKRI_PATH) {
      pageViews += 1;
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(mockNaukriHtml({ jobId: url.searchParams.get("job") ?? "mock", services: MOCK_NAUKRI_PATH }));
    }
    if (req.method === "POST" && url.pathname === `${MOCK_NAUKRI_PATH}${APPLY_PATH}`) {
      const parsed = JSON.parse((await body(req)) || "{}");
      if (parsed.chatBotSDK) {
        directCalls += 1;
        const reply = mockDirectApply(parsed, url.searchParams.get("flow") ?? "questions");
        if (reply.record) sent.push({ path: "direct", answers: reply.record });
        return json(reply.status, reply.json);
      }
      if (parsed.applyData) sent.push({ path: "page", answers: parsed.applyData.answers ?? [] });
      return json(200, mockApplyReply(parsed));
    }
    if (req.method === "POST" && url.pathname === `${MOCK_NAUKRI_PATH}${RESPOND_PATH}`) {
      const parsed = JSON.parse((await body(req)) || "{}");
      if (typeof parsed.conversation === "string") {
        directCalls += 1;
        const reply = mockDirectRespond(parsed.conversation, parsed.input ?? {});
        return json(reply.status, reply.json);
      }
      return json(200, mockRespondReply());
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  const stamp = Date.now();
  const user = await db.user.create({ data: { email: `naukri-direct-${stamp}@wingman.local` } });
  const company = await db.company.create({ data: { slug: `naukri-direct-${stamp}`, name: "Mock Naukri Co", source: "mock", active: false } });
  const appFor = async (flow: string, tag = "") => {
    const externalId = `direct${flow}${tag}${stamp}`;
    const job = await db.job.create({ data: { companyId: company.id, source: "mock", externalId, title: "Java Full Stack Developer", location: "Bengaluru", country: "IN", remoteType: "onsite", description: "Java, Spring Boot, React. 1-3 years.", applyUrl: `http://127.0.0.1:${port}${MOCK_NAUKRI_PATH}?job=${externalId}&flow=${flow}`, postedAt: new Date(), fetchedAt: new Date(), raw: {} } });
    return db.application.create({ data: { userId: user.id, jobId: job.id, status: "queued", fields: [], pendingQuestions: [] } });
  };
  const eventsOf = (applicationId: string) => db.applicationEvent.findMany({ where: { applicationId }, orderBy: { createdAt: "asc" } });
  try {
    await db.profile.create({
      data: { userId: user.id, isTest: true, resumeKey: "x", resumeText: "Full stack developer, Java, Spring Boot, React", fullName: "Mock Tester", email: user.email, city: "Bengaluru", country: "India", yearsExperience: 2, currentTitle: "Full Stack Developer", tracks: ["fullstack"], skills: ["Java", "Spring Boot", "React"], experience: [], education: [], rawJson: {} },
    });
    for (const [key, question, answer] of [
      ["willing_to_relocate", "Are you willing to relocate?", "Yes"],
      ["current_ctc", "Current CTC", "12 LPA"],
      ["notice_period", "Notice period", "1 Month"],
    ] as const) {
      await upsert(user.id, { key, question, answer, source: "user" });
    }

    // 1. Three questions, all through the bot's JSON, no page.
    const chat = await appFor("chat");
    const started = Date.now();
    await runApplication(chat.id);
    const seconds = (Date.now() - started) / 1000;
    const chatDone = await db.application.findUniqueOrThrow({ where: { id: chat.id } });
    const chatEvents = await eventsOf(chat.id);
    check("1. sent directly", chatDone.status === "submitted", `${chatDone.status} ${chatDone.error ?? ""}`);
    check("1. no page was opened", pageViews === 0, `${pageViews} page views`);
    check("1. the mock received the three answers in Naukri's own words, by the direct path", sent.length === 1 && sent[0].path === "direct" && sent[0].answers.join("|") === "Yes|1200000|1 Month", JSON.stringify(sent));
    const fills = chatEvents.filter((event) => event.type === "fill").map((event) => `${(event.data as { key?: string }).key}:${(event.data as { source?: string }).source}`);
    check("1. three answers with their sources", fills.length === 3 && fills[1] === "current_ctc:user" && fills[2] === "notice_period:user", fills.join(","));
    check("1. the rules ran (start, submit) and the send was recorded before it", ["start", "submit"].every((rule) => chatEvents.some((event) => event.type === "rule_check" && event.rule === rule)) && chatEvents.findIndex((event) => event.type === "submit_attempt") < chatEvents.findIndex((event) => event.type === "submit"));
    check("1. Naukri's reply is the confirmation", chatEvents.some((event) => event.type === "submit" && /apply service answered 200 .*sent directly/.test(event.message)));
    const measured = chatEvents.find((event) => event.type === "diagnostic" && (event.data as { path?: string } | null)?.path === "naukri_direct");
    check("1. seconds and bytes recorded", Boolean(measured), measured?.message ?? "none");
    console.log(`     direct run on the mock: ${seconds.toFixed(1)} s end to end (runner included), ${directCalls} requests`);

    // 2. No questions: sent on the first request.
    const instant = await appFor("instant");
    await runApplication(instant.id);
    const instantDone = await db.application.findUniqueOrThrow({ where: { id: instant.id } });
    check("2. no questions: sent on the first request", instantDone.status === "submitted" && pageViews === 0 && sent.length === 2, `${instantDone.status} ${pageViews} views`);

    // 3. Already applied, and never by us: the user's own.
    const applied = await appFor("applied");
    await runApplication(applied.id);
    const appliedDone = await db.application.findUniqueOrThrow({ where: { id: applied.id } });
    check("3. already applied by the user: blocked, nothing sent", appliedDone.status === "blocked" && appliedDone.error === "already_applied_on_site" && sent.length === 2, `${appliedDone.status} ${appliedDone.error}`);

    // 4. A question read only on the page: the window takes the run, and asks for the date of birth.
    const dob = await appFor("questions");
    await runApplication(dob.id);
    const dobDone = await db.application.findUniqueOrThrow({ where: { id: dob.id } });
    const dobEvents = await eventsOf(dob.id);
    const pending = (dobDone.pendingQuestions as Array<{ label: string }>) ?? [];
    check("4. the direct path handed over, saying why", dobEvents.some((event) => event.type === "diagnostic" && /Naukri direct: .*read only on the page.*browser instead/.test(event.message)));
    check("4. the handover carries its reason code for the weekly tally", dobEvents.some((event) => (event.data as { fallback?: string } | null)?.fallback === "chat_kind"));
    check("4. the window ran and asked for the date of birth, nothing sent", dobDone.status === "needs_input" && pending[0]?.label === "What is your date of birth?" && pageViews === 1 && sent.length === 2, `${dobDone.status} ${JSON.stringify(pending)} ${pageViews}`);

    // 5. Switched off: the window, as today.
    process.env.NAUKRI_DIRECT_APPLY = "";
    const off = await appFor("chat", "off");
    const before = directCalls;
    await runApplication(off.id);
    const offDone = await db.application.findUniqueOrThrow({ where: { id: off.id } });
    // The mock page asks its four questions whatever the flow, so the window stops at the date of birth.
    check("5. off: no direct request, the window ran", directCalls === before && pageViews === 2 && offDone.status === "needs_input", `${offDone.status} ${directCalls - before} direct, ${pageViews} views`);

    // 6. The employer's questionnaire (?flow=custom): the first reply's qup.customJobs goes back as qupData after the
    // chat, so Naukri applies instead of sending the questionnaire again (14 Dec, a live apply).
    process.env.NAUKRI_DIRECT_APPLY = "1";
    const custom = await appFor("custom");
    await runApplication(custom.id);
    const customDone = await db.application.findUniqueOrThrow({ where: { id: custom.id } });
    check("6. recruiter's questionnaire: sent directly with qupData, no page", customDone.status === "submitted" && pageViews === 2 && sent.length === 3, `${customDone.status} ${customDone.error ?? ""} ${pageViews} views, ${sent.length} sent`);

    // 7. The qup step answered with Naukri's own page and no verdict (14 Dec, Kotak): the apply once more applies.
    const qupage = await appFor("qupage");
    await runApplication(qupage.id);
    const qupageDone = await db.application.findUniqueOrThrow({ where: { id: qupage.id } });
    check("7. qup step, then Apply once more: sent directly, no page", qupageDone.status === "submitted" && pageViews === 2 && sent.length === 4 && sent[3].answers.length === 3, `${qupageDone.status} ${qupageDone.error ?? ""} ${pageViews} views, ${sent.length} sent`);

    // 8. The employer's questionnaire after the chat (applyRedirectUrl, 14 Dec): its answers go back as Naukri's
    // questionnaire page sends them, applyData { <jobId>: { answers } }, choices as option keys.
    const redirect = await appFor("redirect");
    await runApplication(redirect.id);
    const redirectDone = await db.application.findUniqueOrThrow({ where: { id: redirect.id } });
    check("8. chat, then the questionnaire: sent directly, no page", redirectDone.status === "submitted" && pageViews === 2 && sent.length === 5 && sent[4].answers[0] === "1", `${redirectDone.status} ${redirectDone.error ?? ""} ${pageViews} views ${JSON.stringify(sent[4] ?? null)}`);

    const redirectEvents = await eventsOf(redirect.id);
    check("8. a questionnaire question the chat just answered is not resolved again", redirectEvents.some((event) => event.type === "resolve" && /Answered 2 of the questionnaire as in the chat just now/.test(event.message)), redirectEvents.filter((event) => event.type === "resolve").map((event) => event.message).join(" / "));

    // 9. The questionnaire with no chat.
    const qform = await appFor("qform");
    await runApplication(qform.id);
    const qformDone = await db.application.findUniqueOrThrow({ where: { id: qform.id } });
    const qformFills = (await eventsOf(qform.id)).filter((event) => event.type === "fill").map((event) => `${(event.data as { key?: string }).key}:${(event.data as { source?: string }).source}`);
    check("9. questionnaire alone: sent directly, each answer with its source", qformDone.status === "submitted" && pageViews === 2 && sent.length === 6 && sent[5].answers[0] === "1" && sent[5].answers[1] !== "" && qformFills.length >= 2, `${qformDone.status} ${qformDone.error ?? ""} ${JSON.stringify(sent[5] ?? null)} ${qformFills.join(",")}`);

    // 10. No answer (504) to the first apply and to the first chat answer (14 Dec, a live proxy 504): the apply is sent
    // again after a wait, and after the lost answer the apply again shows the chat, answered from the start.
    const flaky = await appFor("flaky");
    await runApplication(flaky.id);
    const flakyDone = await db.application.findUniqueOrThrow({ where: { id: flaky.id } });
    const flakyEvents = await eventsOf(flaky.id);
    check("10. Naukri not answering: sent again, the chat restarted, sent directly, no page", flakyDone.status === "submitted" && pageViews === 2 && sent.length === 7 && sent[6].answers.length === 3 && flakyEvents.some((event) => /sending the apply again/.test(event.message)), `${flakyDone.status} ${flakyDone.error ?? ""} ${pageViews} views ${JSON.stringify(sent[6] ?? null)}`);
  } finally {
    server.close();
    const shots = await db.applicationEvent.findMany({ where: { application: { userId: user.id }, type: "screenshot" }, select: { message: true } }).catch(() => []);
    for (const shot of shots) await storage.delete(shot.message).catch(() => false);
    await db.user.delete({ where: { id: user.id } }).catch(() => undefined);
    await db.job.deleteMany({ where: { companyId: company.id } });
    await db.company.delete({ where: { id: company.id } }).catch(() => undefined);
    await db.$disconnect();
  }
  console.log(failed === 0 ? "PASS naukri-direct-smoke" : `FAIL naukri-direct-smoke (${failed})`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
