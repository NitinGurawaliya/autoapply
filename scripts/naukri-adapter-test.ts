// K4 (docs/naukri/TASKS.md#k4): Naukri's own Apply, offline.
//
// npx tsx scripts/naukri-adapter-test.ts
//   1. Pure: the job page's state, Naukri's apply-service replies (sent, questions, company site, 406), each drawer
//      question as a field (radio, checkboxes, chips with Skip, multi chips, text, number, date of birth, thanks only),
//      options and dates, and the words the user sees for each new outcome.
//   2. Browser, no network: the mock Naukri page (app/mock/naukri/mock.ts: Naukri's ids and drawer markup) served
//      for www.naukri.com through Playwright routes, with Naukri's two services answered by the routes: signed out,
//      already applied, company site, applied at once, a reCAPTCHA refusal, and a drawer of four questions answered
//      through to Naukri's "applied" reply; a value that fits no option, and Skip.
//   3. Database: the swipe and run gates (not connected, paused, connected; the pace after a press), on smoke rows
//      removed at the end.
import { readFileSync } from "node:fs";
import { chromium, type Page } from "playwright";
import { mockBotQuestion, mockDirectApply, mockDirectRespond, mockNaukriHtml } from "../src/app/mock/naukri/mock";
import { db } from "../src/lib/db";
import { explainOutcome } from "../src/lib/explain";
import { APPLY_QUEUE, HANDOFF_BOARDS } from "../src/lib/queue";
import { NeedsAnswerError } from "../src/modules/apply/adapter";
import { SUBMIT_ATTEMPT } from "../src/modules/apply/outcome";
import { runGate, swipeRefusal } from "../src/modules/apply/sites/gate";
import { answer, ApplyWatch, drawerSnapshot, pressApply, readJobPage, type NaukriStep } from "../src/modules/apply/sites/naukriApply";
import { applyDataOf, dobParts, jobPageState, monthYear, naukriOwnPage, optionFor, optionsFor, questionOf, questionnaireAnswer, questionnaireOf, questionOfReply, readApplyReply, replyInputFor, shortAnswer, validationErrorsOf, type DrawerSnapshot } from "../src/modules/apply/sites/naukriChat";
import { applyBody, cookieHeader, doubledNames, mergeSetCookies, naukriDirectOn } from "../src/modules/apply/sites/naukriDirect";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const snap = (over: Partial<DrawerSnapshot>): DrawerSnapshot => ({ open: true, botTexts: [], messages: 1, radios: [], checkboxes: [], chips: [], multiChips: false, textBox: false, inputType: "text", dob: false, calendar: false, suggestor: false, ...over });

function pure() {
  const signals = { apply: false, companySite: false, applied: false, interest: false, text: "" };
  check("page: Apply", jobPageState({ ...signals, apply: true }) === "apply");
  check("page: Applied wins", jobPageState({ ...signals, apply: true, applied: true }) === "already_applied");
  check("page: company site", jobPageState({ ...signals, companySite: true }) === "company_site");
  check("page: expired", jobPageState({ ...signals, text: "This job is no longer available" }) === "expired");
  check("page: walk-in", jobPageState({ ...signals, interest: true }) === "interest_only");

  check("reply: applied", readApplyReply(200, { jobs: [{ jobId: "7", status: 200 }] }, "7").kind === "sent");
  check("reply: the drawer wins over a 200", readApplyReply(200, { jobs: [{ jobId: "7", status: 200 }], chatbotResponse: { speechResponse: [] } }, "7").kind === "questions");
  check("reply: company site", readApplyReply(200, { jobs: [{ jobId: "7", status: 302 }], applyRedirectUrl: "https://example.com" }, "7").kind === "company_site");
  check("reply: 406 is a check", readApplyReply(406, null, "7").kind === "refused");
  check("reply: one job without its id, 200: sent", readApplyReply(200, { jobs: [{ status: 200 }] }, "7").kind === "sent");
  const odd = readApplyReply(200, { result: { applied: true, message: "secret text" } }, "7");
  check("reply: an unknown shape is recorded by its keys, no values", odd.kind === "unclear" && /object\{result:object\{applied,message\}\}/.test(odd.detail) && !odd.detail.includes("secret"), odd.kind === "unclear" ? odd.detail : odd.kind);
  check("reply: another job's 200 is not ours", readApplyReply(200, { jobs: [{ jobId: "8", status: 200 }] }, "7").kind === "unclear");
  check("reply: not JSON", readApplyReply(200, "<html>", "7").kind === "unclear");
  // The shape with no drawer (14 Dec, the direct-call spike: the owner's already-applied job): applyStatus per job, and a
  // redirect to Naukri's own saveApply page, which is not a company's site.
  const saveApply = "https://www.naukri.com/myapply/saveApply?strJobsarr=7&multiApplyResp=%7B%227%22%3A409001%7D";
  check("reply: 409001 is already applied, not the company's site", readApplyReply(200, { statusCode: 0, applyStatus: { "7": 409001 }, applyRedirectUrl: saveApply, flowType: "default" }, "7").kind === "already_applied");
  check("reply: applyStatus 200 is sent", readApplyReply(200, { statusCode: 0, applyStatus: { "7": 200 }, applyRedirectUrl: saveApply }, "7").kind === "sent");
  check("reply: Naukri's own page with no status is unclear", readApplyReply(200, { applyRedirectUrl: saveApply }, "7").kind === "unclear");
  check("reply: a company's address is still the company's site", readApplyReply(200, { applyStatus: {}, applyRedirectUrl: "https://careers.example.com/apply" }, "7").kind === "company_site");
  check("own page: saveApply yes, a company no", naukriOwnPage(saveApply) && naukriOwnPage("/myapply/saveApply?x=1") && !naukriOwnPage("https://careers.example.com/myapply"));

  const radio = questionOf(snap({ botTexts: ["Hi, kindly answer the recruiter's questions to apply.", "Are you willing to relocate?"], radios: ["Yes", "No"] }), 1);
  check("question: radio after a greeting", radio?.control === "radio" && radio.field.label === "Are you willing to relocate?" && radio.field.type === "select" && radio.field.required && radio.field.options?.join() === "Yes,No", JSON.stringify(radio?.field));
  const chips = questionOf(snap({ botTexts: ["Notice period?"], chips: ["15 Days or less", "1 Month", "Skip this question"] }), 2);
  check("question: chips with Skip are optional, Skip is not an option", chips?.control === "chips" && chips.skip === "Skip this question" && !chips.field.required && chips.field.options?.length === 2);
  const multi = questionOf(snap({ botTexts: ["Your skills?"], chips: ["Java", "React"], multiChips: true }), 3);
  check("question: multi chips are a checkbox group", multi?.control === "multi_chips" && multi.field.type === "checkbox-group");
  const boxes = questionOf(snap({ botTexts: ["Which have you used?"], checkboxes: ["A", "B"] }), 4);
  check("question: checkboxes", boxes?.control === "checkbox" && boxes.field.type === "checkbox-group");
  const text = questionOf(snap({ botTexts: ["Current CTC in lakhs?"], textBox: true, inputType: "number" }), 5);
  check("question: a number box", text?.control === "number" && text.field.type === "number");
  const suggested = questionOf(snap({ botTexts: ["Years of experience in Java?"], textBox: true, chips: ["1", "2", "3"] }), 6);
  check("question: chips beside a text box are only suggestions", suggested?.control === "text");
  const dob = questionOf(snap({ botTexts: ["Your date of birth?"], dob: true, textBox: true }), 7);
  check("question: date of birth", dob?.control === "dob" && dob.field.type === "date");
  check("question: only thanks is no question", questionOf(snap({ botTexts: ["Thank you for your responses."], textBox: true }), 8) === null);
  check("question: a closed drawer is no question", questionOf(snap({ open: false, botTexts: ["Q?"], textBox: true }), 8) === null);
  // 2 Dec: "Nice!" was asked as the question, with the calendar under it.
  check("question: \"Nice!\" alone is no question", questionOf(snap({ botTexts: ["Nice!"], calendar: true }), 9) === null);
  const started = questionOf(snap({ botTexts: ["Nice!", "When did you start your job as a Software Engineer at WorkHub?", "Please tell me the month and year. For example July 2018."], calendar: true }), 9);
  check("question: a hint after the question goes with it", started?.control === "calendar" && started.field.label === "When did you start your job as a Software Engineer at WorkHub? Please tell me the month and year. For example July 2018.", started?.field.label);
  check("month/year: ISO", monthYear("2024-07-15") === "07/2024");
  check("month/year: named", monthYear("July 2018") === "07/2018" && monthYear("Sep, 2021") === "09/2021");
  check("month/year: MM/YYYY and DD/MM/YYYY", monthYear("7/2023") === "07/2023" && monthYear("01/03/2022") === "03/2022");
  check("month/year: not a date", monthYear("soon") === null && monthYear("13/2020") === null);

  check("options: case and spacing aside", optionFor(["Yes", "No"], " yes ") === "Yes");
  check("options: none fits", optionFor(["Yes", "No"], "Maybe") === null);
  check("options: several", optionsFor(["Java", "React", "Go"], "react, Java")?.join() === "React,Java");
  check("options: one part fits none", optionsFor(["Java"], "Java, Rust") === null);
  check("dob: ISO", JSON.stringify(dobParts("1998-04-07")) === JSON.stringify({ day: "07", month: "04", year: "1998" }));
  direct();
  check("dob: day first", JSON.stringify(dobParts("7/4/1998")) === JSON.stringify({ day: "07", month: "04", year: "1998" }));
  check("dob: nonsense", dobParts("April 1998") === null);

  check("words: signed out", explainOutcome("failed", "Naukri signed you out. Sign in to Naukri again from Account, then retry. Nothing was sent.").headline === "Naukri signed you out");
  check("words: a check", explainOutcome("failed", "Naukri asked for a check (a CAPTCHA), so your agent paused Naukri for 24 hours. Nothing was sent.").headline === "Naukri wanted a person");
  check("words: company site", explainOutcome("failed", "Naukri sends this job's applications to the company's own site. Apply there.").headline === "Apply on the company site");
  // One apply queue since 18 Nov, taken only by a worker with a screen (lib/queue.ts); Naukri is not a person-handoff board.
  check("queue: Naukri goes on the one apply queue, never handed to a person by board", APPLY_QUEUE === "apply" && !HANDOFF_BOARDS.includes("naukri"));
  check("words: blocked rules are named", ["source_not_connected", "source_paused", "max_applies_per_day_naukri", "already_applied_on_site"].every((rule) => explainOutcome("blocked", rule).headline !== "Your agent held this one back"));
}

// The direct path's pure parts (docs/naukri/TDD.md 13.19): the bot's JSON read as questions, answers in its own form, the
// page's apply body, the jar's in-memory merge, the path never touching the saved session, and the mock's JSON flow.
function direct() {
  check("direct: off unless switched on", !naukriDirectOn({}) && naukriDirectOn({ NAUKRI_DIRECT_APPLY: "1" }) && !naukriDirectOn({ NAUKRI_DIRECT_APPLY: "true" }));
  const relocate = questionOfReply(mockBotQuestion(0), 1);
  check("bot: a single choice, greeting aside", relocate.kind === "question" && relocate.question.control === "chips" && relocate.question.field.label === "Are you willing to relocate to Bengaluru?" && relocate.question.field.options?.join("|") === "Yes|No" && relocate.question.field.required, JSON.stringify(relocate));
  if (relocate.kind === "question") {
    check("bot: the answer is the option's id and value", JSON.stringify(replyInputFor(relocate.question, relocate.options, "yes")) === JSON.stringify({ text: ["Yes"], id: ["1"] }));
    check("bot: a value naming no option is not sent", replyInputFor(relocate.question, relocate.options, "Maybe") === null);
  }
  const ctc = questionOfReply(mockBotQuestion(1), 2);
  check("bot: a box", ctc.kind === "question" && ctc.question.control === "text" && ctc.question.field.type === "text");
  if (ctc.kind === "question") check("bot: typed text goes with id -1", JSON.stringify(replyInputFor(ctc.question, ctc.options, "1200000")) === JSON.stringify({ text: ["1200000"], id: ["-1"] }));
  const notice = questionOfReply(mockBotQuestion(2), 3);
  check("bot: chips with Skip", notice.kind === "question" && notice.question.skip === "Skip this question" && !notice.question.field.required && notice.question.field.options?.length === 3);
  if (notice.kind === "question") check("bot: Skip is its own chip", JSON.stringify(replyInputFor(notice.question, notice.options, null)) === JSON.stringify({ text: ["Skip this question"], id: ["4"] }));
  check("bot: a date of birth is read only on the page", questionOfReply(mockBotQuestion(3), 4).kind === "unsupported");
  const multi = questionOfReply({ speechResponse: ["Which of these have you used?"], options: [{ id: "a", label: "Java", type: "multiselect" }, { id: "b", label: "React", type: "multiselect" }] }, 5);
  check("bot: several at once", multi.kind === "question" && multi.question.control === "multi_chips" && JSON.stringify(replyInputFor(multi.question, multi.options, "React, Java")) === JSON.stringify({ text: ["React", "Java"], id: ["b", "a"] }));
  const named = questionOfReply({ speechResponse: ["Are you willing to work from Mumbai?"], options: [{ id: "1", label: "Yes" }, { id: "2", label: "No" }], input: { type: "single_select_button" } }, 9);
  check("bot: an input that names the chips is the chips", named.kind === "question" && named.question.control === "chips" && named.question.field.options?.join("|") === "Yes|No");
  const pb = questionOfReply({ speechResponse: [{ type: "text", response: "How many years of experience do you have in Apex?" }], options: [{ name: "0-1", value: "0-1", type: "pb" }, { name: "1-2", value: "1-2", type: "pb" }, { name: "Skip this question", value: "Skip this question", type: "pb" }], input: { type: "single_select_button" } }, 11);
  check("bot: 'pb' options under a single_select_button input are the chips, Skip apart", pb.kind === "question" && pb.question.control === "chips" && pb.question.field.options?.join("|") === "0-1|1-2" && pb.question.skip === "Skip this question", JSON.stringify(pb).slice(0, 200));
  // The employer's questionnaire (jobs[].questionnaire, 14 Dec live shapes).
  const qn = questionnaireOf({ jobs: [{ jobId: "77", isCustom: true, questionnaire: [
    { questionId: "q1", questionName: "Notice period?", questionType: "List Menu", isMandatory: true, answerOption: { "11": "Immediate", "12": "30 days" }, prefillData: [] },
    { questionId: "q2", questionName: "Skills you know?", questionType: "Check Box", isMandatory: false, answerOption: { a: "Java", b: "Go" }, prefillData: [] },
    { questionId: "q3", questionName: "Expected CTC?", questionType: "Text Box", isMandatory: true, answerOption: {}, prefillData: ["15 LPA"] },
  ] }], userPrefilledData: { q1: [{ id: "x", value: "12" }] } }, "77");
  const qs = qn.kind === "questions" ? qn.questions : [];
  check("questionnaire: read as fields, required as Naukri marks them", qs.length === 3 && qs[0].field.type === "select" && qs[0].field.required && qs[1].multi && !qs[1].field.required && qs[2].field.type === "text", JSON.stringify(qs.map((q) => [q.field.type, q.field.required])));
  check("questionnaire: a choice goes back as its option key in a list", JSON.stringify(questionnaireAnswer(qs[0], "30 days")) === '["12"]' && JSON.stringify(questionnaireAnswer(qs[1], "Java, Go")) === '["a","b"]' && questionnaireAnswer(qs[2], "15 LPA") === "15 LPA");
  check("questionnaire: Naukri's own prefill, by key, is kept", qs[0].prefill.includes("12") && JSON.stringify(questionnaireAnswer(qs[0], "12")) === '["12"]' && qs[2].prefill[0] === "15 LPA");
  check("questionnaire: a value naming no option is asked", questionnaireAnswer(qs[0], "Two years") === null);
  check("questionnaire: Naukri's length refusal is read", JSON.stringify(validationErrorsOf({ jobs: [{ jobId: "1", isCustom: true, validationError: [{ field: "52", customErrorCode: 289, message: "The entered length exceeds the max allowed length." }] }] })) === JSON.stringify([{ field: "52", code: 289, message: "The entered length exceeds the max allowed length." }]));
  check("questionnaire: a long answer is cut to its first sentence, then whole words", shortAnswer("I have built Odoo modules for sales and inventory. Also more.", 100) === "I have built Odoo modules for sales and inventory." && shortAnswer("I have built Odoo modules for sales and inventory.", 20) === "I have built Odoo" && shortAnswer("3", 20) === "3");
  check("questionnaire: a date is the page's; none is none", questionnaireOf({ jobs: [{ jobId: "1", questionnaire: [{ questionId: "d", questionName: "Joining date?", questionType: "Date", isMandatory: true }] }] }, "1").kind === "unsupported" && questionnaireOf({ jobs: [{ jobId: "1", status: 200 }] }, "1").kind === "none");
  // Every kind in the chat bundle's own tables (14 Dec): read, and the answer written as the page's control writes it.
  const ask = (input: Record<string, unknown> | null, options: Array<Record<string, unknown>> = []) => questionOfReply({ speechResponse: ["Tell us?"], options, input }, 20);
  const kind = (q: ReturnType<typeof questionOfReply>) => (q.kind === "question" ? `${q.question.control}/${q.format}` : q.kind);
  const answer = (q: ReturnType<typeof questionOfReply>, value: string) => (q.kind === "question" ? JSON.stringify(replyInputFor(q.question, q.options, value, q.format)) : "no question");
  check("kinds: card_pb options are one choice", kind(ask(null, [{ id: "1", name: "Yes", type: "card_pb" }, { id: "2", name: "No", type: "card_pb" }])) === "chips/plain");
  check("kinds: a text box over multiselect options is several", kind(ask({ type: "text" }, [{ id: "a", name: "Java", type: "multiselect" }, { id: "b", name: "Go", type: "multiselect" }])) === "multi_chips/plain");
  check("kinds: multiselect_checkbox is several", kind(ask({ type: "multiselect_checkbox" }, [{ id: "a", name: "Java", type: "multiselect" }])) === "multi_chips/plain");
  check("kinds: single_select_search is one choice", kind(ask({ type: "single_select_search" }, [{ id: "1", name: "Pune", type: "pb" }, { id: "2", name: "Mumbai", type: "pb" }])) === "chips/plain");
  check("kinds: numberwithdecimal is a number box", kind(ask({ type: "numberwithdecimal" })) === "number/plain");
  const sugg = ask({ type: "dd_suggestor" });
  check("kinds: dd_suggestor is typed, id -1", kind(sugg) === "suggest/plain" && answer(sugg, "Bengaluru") === JSON.stringify({ text: ["Bengaluru"], id: ["-1"] }));
  const suggMulti = ask({ type: "dd_suggestor_multi" });
  check("kinds: dd_suggestor_multi splits on commas", answer(suggMulti, "React, Node.js ,") === JSON.stringify({ text: ["React", "Node.js"], id: ["-1", "-1"] }), answer(suggMulti, "React, Node.js ,"));
  const dob = ask({ type: "dob" });
  check("kinds: dob is DD/MM/YYYY", kind(dob) === "dob/dob" && answer(dob, "1999-04-07") === JSON.stringify({ text: ["07/04/1999"], id: ["-1"] }), answer(dob, "1999-04-07"));
  const started = ask({ type: "month_year_start" });
  check("kinds: month_year_start is 'Sept 2024'", answer(started, "2024-09-01") === JSON.stringify({ text: ["Sept 2024"], id: ["-1"] }) && answer(started, "03/2023") === JSON.stringify({ text: ["Mar 2023"], id: ["-1"] }), `${answer(started, "2024-09-01")} ${answer(started, "03/2023")}`);
  check("kinds: date_end is '5 Mar 2024'", answer(ask({ type: "date_end" }), "2024-03-05") === JSON.stringify({ text: ["5 Mar 2024"], id: ["-1"] }), answer(ask({ type: "date_end" }), "2024-03-05"));
  check("kinds: year is the year", answer(ask({ type: "year" }), "Graduated in 2023") === JSON.stringify({ text: ["2023"], id: ["-1"] }));
  check("kinds: a date that is not one asks the user", answer(started, "recently") === "null");
  check("kinds: a file or a date range is the page's", ask(null, [{ id: "1", name: "Upload resume", type: "upload" }]).kind === "unsupported" && ask({ type: "date_range" }).kind === "unsupported");
  const namedMulti = questionOfReply({ speechResponse: ["Which of these have you used?"], options: [{ id: "a", label: "Java", type: "chip" }, { id: "b", label: "React", type: "chip" }], input: { type: "multiselect" } }, 10);
  check("bot: a multiselect input over chips is a multi choice", namedMulti.kind === "question" && namedMulti.question.control === "multi_chips");
  check("bot: an unknown option kind goes to the browser", questionOfReply({ speechResponse: ["Pick a city?"], options: [{ id: "1", label: "Pune", type: "dd_suggestor" }] }, 6).kind === "unsupported");
  const end = questionOfReply({ speechResponse: [{ type: "text", response: "Thank you for your responses." }], options: [], input: null, otherParms: { applyData: { x: 1 } } }, 7);
  check("bot: the last reply carries the apply's data", end.kind === "done" && JSON.stringify(end.applyData) === JSON.stringify({ x: 1 }) && JSON.stringify(applyDataOf({ botItem: { otherParms: { applyData: 2 } } })) === "2");
  check("bot: thanks and nothing else ends it with no data", JSON.stringify(questionOfReply({ speechResponse: ["Thank you!"], options: [] }, 8)) === JSON.stringify({ kind: "done", applyData: null }));

  const body = applyBody("123");
  check("body: the page's own apply body, applySrc never empty", JSON.stringify(body.strJobsarr) === '["123"]' && body.applyTypeId === "107" && body.chatBotSDK === true && body.crossdomain === true && typeof body.applySrc === "string" && body.applySrc.length > 0);

  const now = 1_800_000_000;
  const jar = [
    { name: "nauk_at", value: "old", domain: ".naukri.com", path: "/", expires: now - 3600, httpOnly: true, secure: true, sameSite: "Lax" as const },
    { name: "nauk_rt", value: "rt1", domain: ".naukri.com", path: "/", expires: now + 86400, httpOnly: true, secure: true, sameSite: "Lax" as const },
  ];
  check("jar: an expired token is not sent", cookieHeader(jar, now) === "nauk_rt=rt1");
  mergeSetCookies(jar, ["nauk_at=new; Domain=.naukri.com; Path=/; Max-Age=3600; HttpOnly; Secure", "nauk_rt=rt2; Domain=naukri.com; Path=/; Expires=Wed, 01 Jan 2031 00:00:00 GMT", "gone=x; Domain=.naukri.com; Path=/; Max-Age=0", "other=y; Domain=.example.com; Path=/"], now);
  check("jar: renewed cookies replace the old, another site's are dropped", cookieHeader(jar, now) === "nauk_at=new; nauk_rt=rt2" && jar.length === 2, cookieHeader(jar, now));
  // 14 Dec: a renewal saved beside the browser's own cookie (another domain) signed a user out of Naukri: the browser
  // sent both and Naukri read the spent one. A renewed cookie now replaces every one of its name, in the browser's place.
  const browserJar = [
    { name: "nauk_at", value: "old", domain: ".naukri.com", path: "/", expires: now + 120, httpOnly: true, secure: true, sameSite: "None" as const },
    { name: "nauk_rt", value: "rt1", domain: ".naukri.com", path: "/", expires: now + 86400, httpOnly: true, secure: true, sameSite: "None" as const },
    { name: "is_login", value: "1", domain: "www.naukri.com", path: "/", expires: now + 120, httpOnly: false, secure: true, sameSite: "Lax" as const },
    { name: "nauk_at", value: "older", domain: "www.naukri.com", path: "/", expires: now + 60, httpOnly: false, secure: false, sameSite: "Lax" as const },
  ];
  const changed = mergeSetCookies(browserJar, ["nauk_at=fresh; Path=/; Max-Age=3600; Secure", "nauk_rt=rt2; Domain=naukri.com; Path=/; Max-Age=31536000", "is_login=1; Domain=.naukri.com; Path=/; Max-Age=3600"], now);
  const at = browserJar.filter((cookie) => cookie.name === "nauk_at");
  check("renew: one cookie per name, the new value in the browser's own place and flags", doubledNames(browserJar, now).length === 0 && at.length === 1 && at[0].value === "fresh" && at[0].domain === ".naukri.com" && at[0].httpOnly && at[0].sameSite === "None" && at[0].expires === now + 3600, JSON.stringify(browserJar.map((c) => [c.name, c.domain])));
  check("renew: the header sends each name once", cookieHeader(browserJar, now) === "nauk_at=fresh; nauk_rt=rt2; is_login=1" && changed.join() === "nauk_at,nauk_rt,is_login", cookieHeader(browserJar, now));
  check("renew: a jar with a name twice is caught", doubledNames([...browserJar, { ...browserJar[0], domain: "www.naukri.com" }], now).join() === "nauk_at");
  const directSource = readFileSync("src/modules/apply/sites/naukriDirect.ts", "utf8").replace(/\r\n/g, "\n");
  const ensure = directSource.slice(directSource.indexOf("async ensureLiveToken("), directSource.indexOf("private async saveRenewed"));
  check("renew: saved only after Naukri says signed in with the jar as sent, and never twice a name", ensure.indexOf("doubledNames") > 0 && ensure.indexOf("signedIn(check)") > ensure.indexOf("doubledNames") && ensure.indexOf("saveRenewed(") > ensure.indexOf("signedIn(check)"));
  check("renew: Akamai's cookies are never written from here", /AKAMAI\.test\(name\)/.test(ensure));

  const opened = mockDirectApply({ strJobsarr: ["m1"] }, "chat");
  const conversation = (opened.json as { chatbotResponse: { currentConversationName: string } }).chatbotResponse.currentConversationName;
  const r1 = mockDirectRespond(conversation, { text: ["Yes"], id: ["1"] });
  const r2 = mockDirectRespond(conversation, { text: ["1200000"], id: ["-1"] });
  const r3 = mockDirectRespond(conversation, { text: ["1 Month"], id: ["2"] });
  check("mock: chat flow asks three, then hands back the answers", r1.status === 200 && r2.status === 200 && JSON.stringify(applyDataOf(r3.json)) === JSON.stringify({ answers: ["Yes", "1200000", "1 Month"] }));
  check("mock: the apply with the chat's data applies", mockDirectApply({ strJobsarr: ["m1"], applyData: { answers: ["a"] } }, "chat").record?.join() === "a");
  check("mock: already applied is 409001", readApplyReply(200, mockDirectApply({ strJobsarr: ["m1"] }, "applied").json, "m1").kind === "already_applied");
}

const JOB_URL = "https://www.naukri.com/job-listings-java-full-stack-developer-fixture-bengaluru-1-to-3-years-fixture1";
// The mock Naukri page (app/mock/naukri) as if Naukri served it: its services at naukri.com's own paths.
const html = mockNaukriHtml({ jobId: "fixture1", services: "https://www.naukri.com" });

async function routed(page: Page, applyReply: (body: { applyData?: unknown }) => { status: number; json: unknown }) {
  await page.route("https://www.naukri.com/**", async (route) => {
    const url = route.request().url();
    if (url.includes("/apply-workflow/v1/apply")) {
      const reply = applyReply((route.request().postDataJSON() ?? {}) as { applyData?: unknown });
      return route.fulfill({ status: reply.status, contentType: "application/json", body: JSON.stringify(reply.json) });
    }
    if (url.includes("/botapi/v5/respond")) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ speechResponse: [{ type: "text", response: "next" }], options: [] }) });
    if (url.startsWith(JOB_URL)) return route.fulfill({ status: 200, contentType: "text/html", body: html });
    return route.fulfill({ status: 404, body: "" });
  });
}

const questionsReply = (body: { applyData?: unknown }) =>
  body.applyData ? { status: 200, json: { jobs: [{ jobId: "fixture1", status: 200 }] } } : { status: 200, json: { jobs: [{ jobId: "fixture1", status: 200 }], chatbotResponse: { speechResponse: [{ type: "text", response: "Hi" }] } } };

async function browserChecks() {
  const browser = await chromium.launch({ headless: true });
  const open = async (flow: string, reply: (body: { applyData?: unknown }) => { status: number; json: unknown } = questionsReply) => {
    const page = await browser.newPage();
    await routed(page, reply);
    await page.goto(`${JOB_URL}#${flow}`);
    return page;
  };
  try {
    const signedOut = await readJobPage(await open("signedout"));
    check("window: signed out stops before pressing", signedOut.kind === "stop" && signedOut.stop === "needs_signin", JSON.stringify(signedOut));
    const signedOutGoogle = await readJobPage(await open("signedout-google"));
    check("window: signed out with Login, Register and Continue with Google is a sign-in, not 'no Apply button'", signedOutGoogle.kind === "stop" && signedOutGoogle.stop === "needs_signin", JSON.stringify(signedOutGoogle));
    const applied = await readJobPage(await open("applied"));
    check("window: already applied", applied.kind === "state" && applied.state === "already_applied");
    const company = await readJobPage(await open("company"));
    check("window: company site", company.kind === "state" && company.state === "company_site");

    const instantPage = await open("instant", () => ({ status: 200, json: { jobs: [{ jobId: "fixture1", status: 200 }] } }));
    const ready = await readJobPage(instantPage);
    const instant = await pressApply(instantPage, new ApplyWatch(instantPage, "fixture1"));
    check("window: a job with no questions is sent on Apply", ready.kind === "state" && ready.state === "apply" && instant.kind === "sent", JSON.stringify(instant));

    const refusedPage = await open("refuse", () => ({ status: 406, json: { message: "recaptcha required" } }));
    const refused = await pressApply(refusedPage, new ApplyWatch(refusedPage, "fixture1"));
    check("window: Naukri's 406 stops as a check", refused.kind === "stopped" && refused.stop === "challenge", JSON.stringify(refused));

    // The drawer, four questions through to "applied".
    const page = await open("questions");
    const watch = new ApplyWatch(page, "fixture1");
    let step: NaukriStep = await pressApply(page, watch);
    const seen: string[] = [];
    const replies: Record<string, string> = { radio: "yes", text: "12 LPA", chips: "1 Month", dob: "1998-04-07" };
    let n = 0;
    while (step.kind === "question" && n < 6) {
      n += 1;
      seen.push(`${step.question.control}:${step.question.field.label}`);
      step = await answer(page, watch, step, replies[step.question.control] ?? "x", n);
    }
    check("window: four questions, in order, as fields", seen.join(" | ") === "radio:Are you willing to relocate to Bengaluru? | text:What is your current CTC? | chips:What is your notice period? | dob:What is your date of birth?", seen.join(" | "));
    check("window: sent when Naukri's apply reply says so", step.kind === "sent", JSON.stringify(step));
    const typed = await page.evaluate(() => (window as unknown as { __answers?: string[] }).__answers ?? []);
    check("window: the drawer got Naukri's own option words and a date in its three boxes", typed.join("|") === "Yes|12 LPA|1 Month|07/04/1998", typed.join("|"));
    check("window: the job page then says Applied", await page.locator("#already-applied").isVisible());

    // A saved value that fits none of the options: nothing sent, the question goes to the user.
    const misfitPage = await open("questions");
    const misfitWatch = new ApplyWatch(misfitPage, "fixture1");
    const first = await pressApply(misfitPage, misfitWatch);
    let asked: string | null = null;
    if (first.kind === "question") await answer(misfitPage, misfitWatch, first, "Maybe", 1).catch((error) => (asked = error instanceof NeedsAnswerError ? error.question.label : null));
    const drawerStillOpen = (await drawerSnapshot(misfitPage)).open;
    check("window: a value no option means is asked, with the drawer still open", asked === "Are you willing to relocate to Bengaluru?" && drawerStillOpen, String(asked));

    // Skip on an optional question.
    const skipPage = await open("questions");
    const skipWatch = new ApplyWatch(skipPage, "fixture1");
    let skipStep: NaukriStep = await pressApply(skipPage, skipWatch);
    let m = 0;
    while (skipStep.kind === "question" && m < 6) {
      m += 1;
      skipStep = await answer(skipPage, skipWatch, skipStep, skipStep.question.control === "chips" ? null : (replies[skipStep.question.control] ?? "x"), m);
    }
    const skipped = await skipPage.evaluate(() => (window as unknown as { __answers?: string[] }).__answers ?? []);
    check("window: an optional question is skipped with Naukri's own Skip", skipStep.kind === "sent" && skipped[2] === "Skip this question", skipped.join("|"));
  } finally {
    await browser.close();
  }
}

async function gates() {
  const stamp = Date.now();
  const user = await db.user.create({ data: { email: `naukri-adapter-${stamp}@wingman.local` } });
  const company = await db.company.create({ data: { slug: `smoke${stamp}`, name: "Smoke Co", source: "naukri", active: false } });
  try {
    const job = { source: "naukri", applyVia: null };
    check("gate: not connected refuses the swipe", (await swipeRefusal(user.id, job))?.rule === "source_not_connected");
    const connection = await db.siteConnection.create({ data: { userId: user.id, site: "naukri", status: "limited", consentAt: new Date(), pausedUntil: new Date(Date.now() + 3600_000) } });
    check("gate: paused refuses the swipe", (await swipeRefusal(user.id, job))?.rule === "source_paused");
    await db.siteConnection.update({ where: { id: connection.id }, data: { status: "connected", pausedUntil: null } });
    check("gate: connected lets the swipe through", (await swipeRefusal(user.id, job)) === null);
    check("gate: a job Naukri sends to another board is refused", (await swipeRefusal(user.id, { source: "naukri", applyVia: "greenhouse" }))?.rule === "board_not_supported");
    check("gate: other boards are not its business", (await swipeRefusal(user.id, { source: "greenhouse", applyVia: null })) === null);
    check("gate: the run goes", (await runGate(user.id, "naukri")).kind === "go");
    const row = await db.job.create({ data: { companyId: company.id, source: "naukri", externalId: `smoke${stamp}`, title: "Smoke", location: "Bengaluru", country: "IN", applyUrl: "https://www.naukri.com/job-listings-smoke", description: "", remoteType: "onsite", postedAt: new Date(), fetchedAt: new Date(), raw: {} } });
    const app = await db.application.create({ data: { userId: user.id, jobId: row.id, status: "submitted", fields: [], pendingQuestions: [] } });
    await db.applicationEvent.create({ data: { applicationId: app.id, type: SUBMIT_ATTEMPT, message: "smoke press" } });
    const paced = await runGate(user.id, "naukri", new Date(), () => 0);
    check("gate: a press a moment ago makes the next run wait about a minute", paced.kind === "wait" && paced.rule === "min_minutes_between_applies_naukri" && paced.seconds >= 55 && paced.seconds <= 66, JSON.stringify(paced));
    const later = await runGate(user.id, "naukri", new Date(Date.now() + 2 * 60_000));
    check("gate: two minutes later it goes", later.kind === "go");
  } finally {
    await db.user.delete({ where: { id: user.id } }).catch(() => undefined);
    await db.job.deleteMany({ where: { companyId: company.id } });
    await db.company.delete({ where: { id: company.id } }).catch(() => undefined);
    await db.$disconnect();
  }
}

async function main() {
  pure();
  await browserChecks();
  await gates();
  console.log(failed === 0 ? "PASS naukri-adapter-test" : `FAIL naukri-adapter-test (${failed})`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
