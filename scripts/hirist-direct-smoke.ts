// H3 (docs/hirist/TASKS.md#h3): Hirist's apply as Hirist's own requests (HIRIST_DIRECT_APPLY=1), end to end on the mock.
//
// npx tsx scripts/hirist-direct-smoke.ts
//   Serves the mock Hirist (app/mock/hirist/mock.ts: a job page and a screening page laid out as Hirist's, and its job and
//   screening APIs) on 127.0.0.1, switches the direct path on, and runs the real runner (runApplication) for a test profile,
//   one job per flow: no screening, three screening questions, a question only the user answers, a question kind the direct
//   path leaves to the page, the user's own earlier apply, Hirist's refusal (the window then meets Hirist's profile wizard),
//   a renewal, no answer to the apply, a check, a signed-out session. Then the switch off: the window applies on the mock
//   pages as on Hirist's (no screening, the three questions, already applied). Nothing is sent twice, the direct path opens
//   no page, a check stops the run. Its own rows, removed at the end.
process.env.ENABLE_HIRIST = "1";
process.env.ENABLE_HIRIST_APPLY = "1";
process.env.HIRIST_DIRECT_APPLY = "1";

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
  const { isMockHiristPage, MOCK_HIRIST_PATH, mockHirist, mockHiristHtml, newMockHiristRun, newMockHiristStore } = await import("../src/app/mock/hirist/mock");
  const { answerOf, lakhs, screeningOf } = await import("../src/modules/apply/sites/hiristScreening");
  const { mergeSetCookiesFor, cookieHeaderFor, doubledNamesFor, readHiristApply } = await import("../src/modules/apply/sites/hiristDirect");

  // 0. The pure parts.
  check("0. lakhs: 12 LPA, 1200000, 1.5 Cr", lakhs("12 LPA") === 12 && lakhs("1200000") === 12 && lakhs("1.5 Cr") === 150 && lakhs("none") === null);
  const parsed = screeningOf({ data: [{ id: "q", sections: [{ questions: [{ id: 1, question: "Relocate?", type: 3, mandatory: true }, { id: 2, question: "Skills", type: 1, mandatory: false, answerOptions: ["Java", "React", "Go"] }] }] }] });
  check("0. a questionnaire read, Yes/No as Hirist's 0/1, a multi-select as option indexes", parsed.kind === "questions" && answerOf(parsed.questions[0], "No") === 1 && JSON.stringify(answerOf(parsed.questions[1], "React, Go")) === "[1,2]" && answerOf(parsed.questions[1], "Rust") === null);
  check("0. no data is no screening; an unknown type is the page's", screeningOf({ data: [] }).kind === "none" && screeningOf({ data: [{ id: 1, sections: [{ questions: [{ id: 1, question: "Video", type: 6 }] }] }] }).kind === "unsupported");
  const jar = [
    { name: "at", value: "old", domain: ".hirist.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" as const },
    { name: "other", value: "x", domain: "www.hirist.com", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" as const },
  ];
  const changed = mergeSetCookiesFor(jar, ["at=new; Domain=hirist.com; Path=/; HttpOnly", "evil=1; Domain=example.com"], "gladiator.hirist.com");
  check("0. a renewed cookie replaces its own, keeps the browser's flags, never a cookie of another site", changed.join() === "at" && cookieHeaderFor(jar, "gladiator.hirist.com") === "at=new" && doubledNamesFor(jar, "gladiator.hirist.com").length === 0 && jar[0].httpOnly);
  check("0. Hirist's replies read", readHiristApply(200, { message: "Job Applied Successfully" }).kind === "sent" && readHiristApply(400, { error: { name: "JOB_ALREADY_APPLIED" } }).kind === "already_applied" && readHiristApply(400, { error: { name: "X", message: "no" } }).kind === "refused" && readHiristApply(500, null).kind === "unclear");

  const runs = new Map<string, ReturnType<typeof newMockHiristRun>>();
  const store = newMockHiristStore();
  const sent: Array<{ flow: string; kind: string; job: string; answers?: unknown[] }> = [];
  let pageViews = 0;
  // Pages opened per flow while the direct path is on (the window's, after a fallback).
  const viewsOn = new Map<string, number>();
  let switchOn = true;
  let directCalls = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname.slice(MOCK_HIRIST_PATH.length);
    const flow = url.searchParams.get("flow") ?? "instant";
    // The browser's own asks (its icon): not a page of ours.
    if (!url.pathname.startsWith(MOCK_HIRIST_PATH)) {
      res.writeHead(404);
      return res.end();
    }
    if (req.method === "GET" && isMockHiristPage(path)) {
      pageViews += 1;
      if (switchOn) viewsOn.set(flow, (viewsOn.get(flow) ?? 0) + 1);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(mockHiristHtml({ jobId: url.searchParams.get("job") ?? "mock", flow }));
    }
    // The direct path's calls only (the page's own carry its run id from the page's script, prefixed "p").
    const id = String(req.headers["x-mock-run"] ?? "none");
    if (!/^\d{13}[a-z0-9]+$/.test(id)) directCalls += 1;
    if (!runs.has(id)) runs.set(id, newMockHiristRun());
    const text = req.method === "POST" ? await body(req) : "";
    const parsed = text ? JSON.parse(text) : null;
    const reply = mockHirist({ run: runs.get(id)!, store, method: req.method ?? "GET", path, flow, query: url.searchParams, body: parsed });
    if (reply.sent) sent.push({ flow, kind: reply.sent.kind, job: String(url.searchParams.get("jobcode") ?? parsed?.associationPublished ?? ""), ...(reply.sent.kind === "answers" ? { answers: reply.sent.answers } : {}) });
    res.writeHead(reply.status, { "Content-Type": "application/json" });
    res.end(reply.json === null ? "" : JSON.stringify(reply.json));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  const stamp = Date.now();
  const user = await db.user.create({ data: { email: `hirist-direct-${stamp}@wingman.local` } });
  const company = await db.company.create({ data: { slug: `hirist-direct-${stamp}`, name: "Mock Hirist Co", source: "mock", active: false } });
  const appFor = async (flow: string, tag = "") => {
    const externalId = `${1000 + Math.floor(Math.random() * 9000)}${stamp % 100000}`;
    const job = await db.job.create({ data: { companyId: company.id, source: "mock", externalId: `${externalId}${tag}`, title: "Java Full Stack Developer", location: "Bengaluru", country: "IN", remoteType: "onsite", description: "Java, Spring Boot, React. 1-3 years.", applyUrl: `http://127.0.0.1:${port}${MOCK_HIRIST_PATH}?job=${externalId}${tag}&flow=${flow}`, postedAt: new Date(), fetchedAt: new Date(), raw: {} } });
    return db.application.create({ data: { userId: user.id, jobId: job.id, status: "queued", fields: [], pendingQuestions: [] } });
  };
  const eventsOf = (applicationId: string) => db.applicationEvent.findMany({ where: { applicationId }, orderBy: { createdAt: "asc" } });
  const run = async (flow: string, tag = "") => {
    const app = await appFor(flow, tag);
    await runApplication(app.id);
    return { done: await db.application.findUniqueOrThrow({ where: { id: app.id } }), events: await eventsOf(app.id) };
  };
  const fallbackOf = (events: Awaited<ReturnType<typeof eventsOf>>) => events.map((event) => (event.data as { fallback?: string } | null)?.fallback).find(Boolean) ?? null;
  const sentFor = (flow: string, kind: string) => sent.filter((entry) => entry.flow === flow && entry.kind === kind);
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

    // 1. No screening: the apply, Hirist's reply the evidence.
    const started = Date.now();
    const instant = await run("instant");
    const seconds = (Date.now() - started) / 1000;
    check("1. no screening: sent directly", instant.done.status === "submitted" && sentFor("instant", "apply").length === 1, `${instant.done.status} ${instant.done.error ?? ""}`);
    check("1. the rules ran (start, submit), the send recorded before it", ["start", "submit"].every((rule) => instant.events.some((event) => event.type === "rule_check" && event.rule === rule)) && instant.events.findIndex((event) => event.type === "submit_attempt") < instant.events.findIndex((event) => event.type === "submit"));
    check("1. Hirist's reply is the confirmation", instant.events.some((event) => event.type === "submit" && /apply service answered 200 .*sent directly/.test(event.message)));
    check("1. seconds and bytes recorded", instant.events.some((event) => (event.data as { path?: string } | null)?.path === "hirist_direct" && typeof (event.data as { bytes?: unknown }).bytes === "number"));
    console.log(`     direct run on the mock: ${seconds.toFixed(1)} s end to end (runner included)`);

    // 2. Three screening questions: from the standing answers, in the widget's own form.
    const screening = await run("screening");
    const answers = sentFor("screening", "answers")[0]?.answers ?? [];
    check("2. screening: sent directly", screening.done.status === "submitted" && sentFor("screening", "apply").length === 1, `${screening.done.status} ${screening.done.error ?? ""}`);
    check("2. the answers as Hirist's widget sends them (Yes = 0, 12 lakhs, the option's index)", JSON.stringify(answers) === JSON.stringify([{ id: 1, answer: 0 }, { id: 2, answer: 12 }, { id: 3, answer: 2 }]), JSON.stringify(answers));
    const fills = screening.events.filter((event) => event.type === "fill").map((event) => `${(event.data as { key?: string }).key}:${(event.data as { source?: string }).source}`);
    check("2. three answers with their sources", fills.length === 3 && fills.some((fill) => /^current_ctc:(user|matched)$/.test(fill)) && fills.includes("notice_period:user"), fills.join(","));

    // 3. A question only the user answers: asked once, nothing of the screening or the apply sent.
    const ask = await run("ask");
    const pending = (ask.done.pendingQuestions as Array<{ label: string }>) ?? [];
    check("3. the date of birth: needs you, nothing sent", ask.done.status === "needs_input" && pending.some((question) => question.label === "What is your date of birth?") && sentFor("ask", "answers").length === 0 && sentFor("ask", "apply").length === 0, `${ask.done.status} ${JSON.stringify(pending)}`);

    // 4. A question kind left to the page: the browser path, with its reason code. Hirist's page shows no control for it,
    // so the window cannot answer it either: not sent.
    const kindViews = pageViews;
    const kind = await run("kind");
    check("4. a video question: handed to the browser, saying why; the page shows no box for it, nothing sent", fallbackOf(kind.events) === "screening_kind" && pageViews > kindViews && kind.done.status !== "submitted" && sentFor("kind", "apply").length === 0, `${fallbackOf(kind.events)} ${kind.done.status} ${kind.done.error ?? ""}`);

    // 5. Already applied, and never by us: the user's own.
    const applied = await run("applied");
    check("5. already applied by the user: blocked", applied.done.status === "blocked" && applied.done.error === "already_applied_on_site", `${applied.done.status} ${applied.done.error}`);

    // 6. Hirist refuses (an incomplete profile): the browser path, saying why.
    const profile = await run("profile");
    check("6. Hirist refused: handed to the browser with its words", fallbackOf(profile.events) === "apply_refused" && profile.events.some((event) => /PROFILE_INCOMPLETE/.test(event.message)), `${fallbackOf(profile.events)}`);
    check("6. the window met Hirist's profile wizard: not sent, the user told to finish the profile", profile.done.status !== "submitted" && /profile/i.test(profile.done.error ?? "") && sentFor("profile", "apply").length === 0, `${profile.done.status} ${profile.done.error ?? ""}`);

    // 7. The session needs Hirist's own refresh first.
    const renew = await run("renew");
    check("7. a 406: renewed with Hirist's refresh, then sent", renew.done.status === "submitted" && sentFor("renew", "apply").length === 1, `${renew.done.status} ${renew.done.error ?? ""}`);

    // 8. No answer to the apply: sent once more after a wait, and Hirist's "already applied" then confirms it.
    const flaky = await run("flaky");
    check("8. no answer: sent again, already applied is the confirmation", flaky.done.status === "submitted" && flaky.events.some((event) => /applied after your agent's send/.test(event.message)), `${flaky.done.status} ${flaky.done.error ?? ""}`);

    // 9. A check: the run stops, never answered, no browser.
    const checked = await run("check");
    check("9. a check stops the run, nothing sent, not handed to the browser", checked.done.status === "failed" && /asked for a check/.test(checked.done.error ?? "") && fallbackOf(checked.events) === null && sentFor("check", "apply").length === 0, `${checked.done.status} ${checked.done.error}`);

    // 10. Signed out: before any job-naming call, so no send was attempted.
    const signedOut = await run("signedout");
    check("10. signed out: handed over before the submit gate", fallbackOf(signedOut.events) === "signed_out" && !signedOut.events.some((event) => event.type === "submit_attempt"), `${fallbackOf(signedOut.events)}`);

    // 10a. As live on 14 Dec (BitScale): Hirist applies when it takes the answers and refuses "screening done" as already
    // applied. Sent directly: the apply's "already applied" after our answers confirms it, no page.
    const taken = await run("taken");
    check("10a. Hirist took it with the answers: the refused last step is no handover, sent directly", taken.done.status === "submitted" && fallbackOf(taken.events) === null && taken.events.some((event) => /screening done answered 400 JOB_ALREADY_APPLIED/.test(event.message)) && taken.events.some((event) => /applied after your agent's send/.test(event.message)), `${taken.done.status} ${taken.done.error ?? ""} ${fallbackOf(taken.events)}`);

    const directViews = pageViews;
    const decided = ["instant", "screening", "taken", "ask", "applied", "renew", "flaky", "check"];
    check("a run the direct path decided opened no page; only its handovers did", decided.every((flow) => !viewsOn.has(flow)) && ["kind", "profile", "signedout"].every((flow) => viewsOn.has(flow)), JSON.stringify([...viewsOn]));
    check("10. signed out: the window then saw Hirist's page signed out, nothing sent", signedOut.done.status !== "submitted" && sentFor("signedout", "apply").length === 0, `${signedOut.done.status} ${signedOut.done.error ?? ""}`);
    switchOn = false;

    // 11–13. Switched off: the window applies on the mock pages as on Hirist's, with no direct request.
    process.env.HIRIST_DIRECT_APPLY = "";
    const before = directCalls;
    const offInstant = await run("instant", "off");
    check("11. off, no screening: the window pressed Apply, Hirist's reply the evidence", offInstant.done.status === "submitted" && sentFor("instant", "apply").length === 2 && offInstant.events.some((event) => event.type === "submit" && /apply service answered 200/.test(event.message)), `${offInstant.done.status} ${offInstant.done.error ?? ""}`);
    const offScreening = await run("screening", "off");
    const pageAnswers = sentFor("screening", "answers")[1]?.answers ?? [];
    check("12. off, three questions: answered on the screening page, the salary in lakhs in its number box", offScreening.done.status === "submitted" && JSON.stringify(pageAnswers) === JSON.stringify([{ id: 1, answer: 0 }, { id: 2, answer: 12 }, { id: 3, answer: 2 }]), `${offScreening.done.status} ${offScreening.done.error ?? ""} ${JSON.stringify(pageAnswers)}`);
    const offApplied = await run("applied", "off");
    check("13. off, already applied: the page says Applied, blocked", offApplied.done.status === "blocked" && offApplied.done.error === "already_applied_on_site", `${offApplied.done.status} ${offApplied.done.error}`);
    check("11–13. off: no direct request, the window opened the pages", directCalls === before && pageViews > directViews, `${directCalls - before} direct, ${pageViews - directViews} views`);

    const applies = sent.filter((entry) => entry.kind === "apply").map((entry) => entry.job);
    const answered = sent.filter((entry) => entry.kind === "answers").map((entry) => entry.job);
    check("nothing was ever sent twice for a job", new Set(applies).size === applies.length && new Set(answered).size === answered.length && answered.length === 3, JSON.stringify(sent.map((entry) => `${entry.flow}:${entry.kind}`)));
  } finally {
    server.close();
    const shots = await db.applicationEvent.findMany({ where: { application: { userId: user.id }, type: "screenshot" }, select: { message: true } }).catch(() => []);
    for (const shot of shots) await storage.delete(shot.message).catch(() => false);
    await db.user.delete({ where: { id: user.id } }).catch(() => undefined);
    await db.job.deleteMany({ where: { companyId: company.id } });
    await db.company.delete({ where: { id: company.id } }).catch(() => undefined);
    await db.$disconnect();
  }
  console.log(failed === 0 ? "PASS hirist-direct-smoke" : `FAIL hirist-direct-smoke (${failed})`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
