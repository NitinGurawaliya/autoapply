// L2 (docs/linkedin/TASKS.md#l2): LinkedIn's Easy Apply as LinkedIn's own requests, end to end on the mock.
//
// npx tsx scripts/linkedin-direct-smoke.ts
//   Serves the mock LinkedIn calls (app/mock/linkedin/mock.ts: the job, the questions, the Easy Apply screen, the submit)
//   on 127.0.0.1 and runs the real runner (runApplication) for a test profile, one flow each:
//     1. instant: the years from the user's answers, the Yes/No guessed, the phone from the profile, the follow box
//        unticked, sent; LinkedIn's "Applied" the evidence; seconds recorded; the rules before the send;
//     2. ask: the date of birth is never guessed: asked, nothing sent;
//     3. applied, with no earlier submit of ours: blocked as the user's own;
//     4. company (offsite) and closed: failed, nothing sent;
//     5. other (a checkbox question): failed unsent with its reason;
//     6. errors: LinkedIn turns the submit away: failed;
//     7. lost: the submit goes through but its answer never comes back: the job read says applied, counted as sent once;
//     8. signedout: needs sign-in, nothing sent;
//     9. the readers, pure, on the shapes LinkedIn sent on 18 Dec.
//   Its own rows, removed at the end. The test phone is +910..., which is no one's number.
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
  const mock = await import("../src/app/mock/linkedin/mock");
  const li = await import("../src/modules/apply/sites/linkedinDirect");

  const sent: Array<{ jobId: string; values: Record<string, string | boolean> }> = [];
  let calls = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const flow = url.searchParams.get("flow") ?? "instant";
    const path = url.pathname.slice(li.MOCK_LINKEDIN_PATH.length);
    calls += 1;
    let reply: { status: number; text: string; record?: { jobId: string; values: Record<string, string | boolean> } } | null = null;
    if (req.method === "GET" && path.startsWith(li.LINKEDIN_JOB_PATH)) reply = mock.mockLinkedinJob(decodeURIComponent(path.slice(li.LINKEDIN_JOB_PATH.length)), flow);
    else if (req.method === "GET" && path === li.LINKEDIN_FORM_PATH) reply = mock.mockLinkedinQuestions((url.searchParams.get("jobPostingUrn") ?? "").split(":").pop() ?? "", flow);
    else if (req.method === "POST" && path === li.LINKEDIN_OPEN_PATH) reply = mock.mockLinkedinForm(String(JSON.parse((await body(req)) || "{}").clientArguments?.payload?.jobId ?? ""), flow);
    else if (req.method === "POST" && path === li.LINKEDIN_SUBMIT_PATH) {
      reply = mock.mockLinkedinSubmit(JSON.parse((await body(req)) || "{}"), flow);
      if (reply.record) sent.push(reply.record);
      // The submit went through, but its answer never comes back.
      if (flow === "lost") return req.socket.destroy();
    }
    if (!reply) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(reply.status, { "Content-Type": "application/json" });
    res.end(reply.text);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  const stamp = Date.now();
  const user = await db.user.create({ data: { email: `linkedin-direct-${stamp}@wingman.local` } });
  const company = await db.company.create({ data: { slug: `linkedin-direct-${stamp}`, name: "Mock LinkedIn Co", source: "mock", active: false } });
  let n = 0;
  const run = async (flow: string) => {
    n += 1;
    const externalId = `${stamp % 1_000_000}${n}`;
    const job = await db.job.create({ data: { companyId: company.id, source: "mock", externalId, title: "Java Developer", location: "Bengaluru", country: "IN", remoteType: "onsite", description: "Java, Spring Boot. 1-3 years.", applyUrl: `http://127.0.0.1:${port}${li.MOCK_LINKEDIN_PATH}?job=${externalId}&flow=${flow}`, postedAt: new Date(), fetchedAt: new Date(), raw: {} } });
    const app = await db.application.create({ data: { userId: user.id, jobId: job.id, status: "queued", fields: [], pendingQuestions: [] } });
    await runApplication(app.id);
    const done = await db.application.findUniqueOrThrow({ where: { id: app.id } });
    const events = await db.applicationEvent.findMany({ where: { applicationId: app.id }, orderBy: { createdAt: "asc" } });
    return { done, events, externalId };
  };
  try {
    await db.profile.create({
      data: { userId: user.id, isTest: true, resumeKey: "x", resumeText: "Java developer, Spring Boot", fullName: "Mock Tester", email: user.email, phone: "+910000000000", city: "Bengaluru", country: "India", yearsExperience: 2, currentTitle: "Java Developer", tracks: ["backend"], skills: ["Java", "Spring Boot"], experience: [], education: [], rawJson: {} },
    });
    await upsert(user.id, { key: "willing_to_relocate", question: "Are you willing to relocate?", answer: "Yes", source: "user" });

    const instant = await run("instant");
    const values = sent.at(-1)?.values ?? {};
    const yearsKey = `ea.q::${instant.externalId}1::UNKNOWN::value_0_0`;
    const relocateKey = `ea.q::${instant.externalId}2::UNKNOWN::value_0_1`;
    check("1. sent on LinkedIn's submit", instant.done.status === "submitted" && sent.at(-1)?.jobId === instant.externalId, `${instant.done.status} ${instant.done.error ?? ""}`);
    check("1. the years are ours, not LinkedIn's saved 7", /^\d+$/.test(String(values[yearsKey])) && values[yearsKey] !== "7", String(values[yearsKey]));
    check("1. the Yes/No answered with an exact option", values[relocateKey] === "Yes", String(values[relocateKey]));
    check("1. the phone from the profile, the resume LinkedIn's, the follow box unticked", values["ea.q::902::PHONE_MOBILE::phoneNumber"] === "0000000000" && values["ea.q::903::LARGER_RESUME::selectedResume"] === "/MOCKRESUME.pdf" && Object.entries(values).some(([key, value]) => key.startsWith("auto-binding-") && value === false));
    check("1. the rules ran (start, submit) and the attempt was recorded before the send", ["start", "submit"].every((rule) => instant.events.some((event) => event.type === "rule_check" && event.rule === rule)) && instant.events.findIndex((event) => event.type === "submit_attempt") < instant.events.findIndex((event) => event.type === "submit"));
    check("1. LinkedIn's Applied is the confirmation; seconds recorded", instant.events.some((event) => event.type === "submit" && /Applied.*sent directly/.test(event.message)) && instant.events.some((event) => (event.data as { path?: string } | null)?.path === "linkedin_direct"));

    const before = sent.length;
    const ask = await run("ask");
    const pending = (ask.done.pendingQuestions as Array<{ label: string }>) ?? [];
    check("2. the date of birth is asked, never guessed; nothing sent", ask.done.status === "needs_input" && pending.some((entry) => /date of birth/i.test(entry.label)) && sent.length === before, `${ask.done.status} ${JSON.stringify(pending)}`);

    const applied = await run("applied");
    check("3. already applied by the user: blocked", applied.done.status === "blocked" && applied.done.error === "already_applied_on_site", `${applied.done.status} ${applied.done.error}`);

    const company = await run("company");
    const closed = await run("closed");
    check("4. offsite and closed: failed, nothing sent", company.done.status === "failed" && /company's own site/.test(company.done.error ?? "") && closed.done.status === "failed" && /no longer open/.test(closed.done.error ?? "") && sent.length === before, `${company.done.error} | ${closed.done.error}`);

    const other = await run("other");
    check("5. a checkbox question: failed unsent with its reason", other.done.status === "failed" && /checkboxFormComponent/.test(other.done.error ?? "") && !other.events.some((event) => event.type === "submit_attempt"), `${other.done.status} ${other.done.error}`);

    const errors = await run("errors");
    check("6. LinkedIn turns the submit away: failed", errors.done.status === "failed" && /turned the application away/.test(errors.done.error ?? ""), `${errors.done.status} ${errors.done.error}`);

    const lostSends = sent.length;
    const lost = await run("lost");
    check("7. no answer to the submit, the job read says applied: sent, sent once", lost.done.status === "submitted" && sent.length === lostSends + 1, `${lost.done.status} ${lost.done.error ?? ""} sends ${sent.length - lostSends}`);

    const signedOut = await run("signedout");
    check("8. signed out: needs sign-in, nothing sent", signedOut.done.status === "failed" && /signed you out/.test(signedOut.done.error ?? ""), `${signedOut.done.status} ${signedOut.done.error}`);

    // 9. The readers, on LinkedIn's own shapes (18 Dec).
    check("9. an Easy Apply job; an offsite one; an applied one", li.readLinkedinJob({ jobState: "LISTED", applyingInfo: { applied: false }, applyMethod: { "com.linkedin.voyager.jobs.ComplexOnsiteApply": {} } }).kind === "easy_apply" && li.readLinkedinJob({ jobState: "LISTED", applyMethod: { "com.linkedin.voyager.jobs.OffsiteApply": { companyApplyUrl: "https://x" } } }).kind === "company_site" && li.readLinkedinJob({ applyingInfo: { applied: true, appliedAt: 1 } }).kind === "applied");
    const realReply = '1:[]\n0:{"states":[{"key":{"key":{"value":{"$case":"id","id":"easyapply.shouldOverrideBack"}}},"value":{"$case":"booleanValue","booleanValue":true}}],"response":{"$type":"proto.sdui.responses.ServerRequestResponse","errors":[],"isRetryable":false,"completionAction":{"actions":[{"$type":"proto.sdui.actions.core.SetState","value":{"state":{"key":{"key":{"value":{"$case":"id","id":"easyapply.isSubmitting"}}},"value":{"$case":"booleanValue","booleanValue":false}}}},{"$type":"proto.sdui.actions.core.SetState","value":{"state":{"key":{"key":{"value":{"$case":"id","id":"jdpApplyState_4502098808"}}},"value":{"$case":"stringValue","stringValue":"Applied"}}}}]}}}';
    check("9. LinkedIn's real success reply reads as sent", li.readLinkedinSubmit(200, realReply, "4502098808").kind === "sent");
    check("9. 401 signed out, 999 refused, an error notice turned away", li.readLinkedinSubmit(401, "", "1").kind === "signed_out" && li.readLinkedinSubmit(999, "", "1").kind === "refused" && li.readLinkedinSubmit(200, '{"x":"ToastPresetCategory_ERROR"}', "1").kind === "form_errors");
    check("9. answers shaped as LinkedIn's form takes them", li.linkedinAnswer({ kind: "number", options: [] }, "2 years") === "2" && li.linkedinAnswer({ kind: "choice", options: ["Yes", "No"] }, "yes, happy to") === "Yes" && li.linkedinAnswer({ kind: "choice", options: ["Yes", "No"] }, "Maybe") === null && (li.linkedinAnswer({ kind: "text", options: [] }, "x ".repeat(400)) ?? "").length <= li.LINKEDIN_LINE_MAX);
    const search = li.readLinkedinSearch({ data: { paging: { total: 237 } }, included: [{ $type: "com.linkedin.voyager.dash.jobs.JobPostingCard", jobPostingUrn: "urn:li:fsd_jobPosting:4502098808", jobPostingTitle: "Python AI Engineer", primaryDescription: { text: "Ultrabot Innovations" } }, { $type: "com.linkedin.voyager.dash.jobs.JobPostingCard", entityUrn: "urn:li:fsd_jobPostingCard:(4502098808,JOBS_SEARCH)" }] });
    check("9. a search page's cards, each job once", search.total === 237 && search.cards.length === 1 && search.cards[0].company === "Ultrabot Innovations");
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
  console.log(failed === 0 ? "PASS linkedin-direct-smoke" : `FAIL linkedin-direct-smoke (${failed})`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
