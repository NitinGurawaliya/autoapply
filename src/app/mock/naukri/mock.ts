// The mock Naukri job page and chat drawer (K4b, docs/naukri/TDD.md 11 item 4): what test profiles and automated tests
// apply on instead of Naukri. One source for the app's /mock/naukri (route.ts and its two service routes), the offline
// adapter test (scripts/naukri-adapter-test.ts) and the end-to-end smoke (scripts/naukri-mock-smoke.ts).
//
// The ids and the drawer's markup are copied from Naukri's own code (5 Nov recon: the job page's app/jd/page chunk; the
// drawer's chatbot-workflow-utility/v5 bundle and its templates for botMsg, ssrc__radio, chatbot_Chip, textArea,
// dob__input, sendMsg). Its script stands in for Naukri's: Apply posts to the apply service, each answer to the bot, and
// the drawer's last answer posts the apply again. The adapter (modules/apply/sites/naukriApply.ts) tells the services
// by their paths, so the same code drives the real page and this one.
//
// The flow is the URL's hash: #questions (default), #instant, #refuse, #applied, #company, #signedout, #signedout-google
// (14 Dec, Naukri's page signed out: Login and Register in its header with no #login_Layer, "Continue with Google" for Apply).

export const MOCK_NAUKRI_PATH = "/mock/naukri";
export const APPLY_PATH = "/cloudgateway-workflow/workflow-services/apply-workflow/v1/apply";
export const RESPOND_PATH = "/cloudgateway-chatbot/chatbot-services/botapi/v5/respond";

/** The questions the mock asks, one per step, in Naukri's own control kinds. Labels match the answer keys' synonyms. */
export const MOCK_NAUKRI_QUESTIONS = [
  { text: ["Hi, kindly answer the recruiter's questions to apply.", "Are you willing to relocate to Bengaluru?"], kind: "radio", options: ["Yes", "No"] },
  { text: ["What is your current CTC?"], kind: "text" },
  { text: ["What is your notice period?"], kind: "chips", options: ["15 Days or less", "1 Month", "2 Months", "Skip this question"] },
  { text: ["What is your date of birth?"], kind: "dob" },
] as const;

export type MockApplyBody = { strJobsarr?: string[]; applyData?: { answers?: string[] } };

/**
 * The mock apply service: the first press opens the drawer (as Naukri does for a job with questions), the press after
 * the drawer's last answer applies. #instant applies at once.
 */
export function mockApplyReply(body: MockApplyBody, instant = false) {
  const jobId = body.strJobsarr?.[0] ?? "mock";
  if (body.applyData || instant) return { jobs: [{ jobId, status: 200 }] };
  return { jobs: [{ jobId, status: 200 }], chatbotResponse: { speechResponse: [{ type: "text", response: "Hi" }], currentConversationName: "mock" } };
}

export const mockRespondReply = () => ({ speechResponse: [{ type: "text", response: "next" }], options: [] });

// ---- The same questions as Naukri's chat bot sends them (JSON), for the direct path (docs/naukri/TDD.md 13.19) --------
// The direct path posts the page's own apply body (chatBotSDK: true) and each answer as { input: { text, id },
// conversation, … }; the mock page posts neither, so it keeps the exchange above. The flow comes from the job URL
// (?flow= or its hash): "questions" (the four, the date of birth last, read only in the browser), "chat" (the first three),
// "instant", "applied" (Naukri's "already applied", 409001), "refuse" (406).

export type MockBotInput = { text?: string[]; id?: string[] };
type MockChat = { flow: string; answers: string[]; jobId: string };
// The conversations in flight, per process (the two service routes and the tests share them through globalThis).
const chats = ((globalThis as { __mockNaukriChats?: Map<string, MockChat> }).__mockNaukriChats ??= new Map<string, MockChat>());
// #flaky (14 Dec, a live proxy 504): the first apply and the first answer of each job get no answer (504), once each.
const flaked = ((globalThis as { __mockNaukriFlaked?: Set<string> }).__mockNaukriFlaked ??= new Set<string>());
// Chats that ended with no applyData, by job: Naukri keeps the answers with the job (flows qupage, redirect).
const finished = ((globalThis as { __mockNaukriFinished?: Map<string, string[]> }).__mockNaukriFinished ??= new Map<string, string[]>());

/** Question `index` of MOCK_NAUKRI_QUESTIONS as the bot's JSON reply (options with ids, or a box). */
export function mockBotQuestion(index: number) {
  const question = MOCK_NAUKRI_QUESTIONS[index];
  const speechResponse = question.text.map((response) => ({ type: "text", response }));
  if (question.kind === "radio") return { speechResponse, options: question.options.map((label, i) => ({ id: String(i + 1), label, type: "single_select_button" })), input: null };
  if (question.kind === "chips") return { speechResponse, options: question.options.map((label, i) => ({ id: String(i + 1), label, type: "chip" })), input: null };
  if (question.kind === "dob") return { speechResponse, options: [], input: { type: "date" } };
  return { speechResponse, options: [], input: { type: "text" } };
}

const appliedReply = (jobId: string, code: number) => ({ statusCode: 0, applyStatus: { [jobId]: code }, applyRedirectUrl: `/myapply/saveApply?strJobsarr=${jobId}&multiApplyResp=${encodeURIComponent(JSON.stringify({ [jobId]: code }))}`, flowType: "default" });

/**
 * The apply service for the direct path's body. `record`: the answers to keep as a MockSubmission (it applied); null
 * when nothing was applied.
 */
// The employer's questionnaire as the live replies carry it (14 Dec): a choice, a box, an optional checkbox list.
const QUESTIONNAIRE = [
  { questionId: "101", questionName: "Are you willing to relocate to Bengaluru?", questionType: "Radio Button", isMandatory: true, answerOption: { "1": "Yes", "2": "No" }, prefillData: [] },
  { questionId: "102", questionName: "What is your current CTC?", questionType: "Text Box", isMandatory: true, answerOption: {}, prefillData: [] },
  { questionId: "103", questionName: "Which of these have you used?", questionType: "Check Box", isMandatory: false, answerOption: { "1": "Java", "2": "React", "3": "Cobol" }, prefillData: [] },
  { questionId: "104", questionName: "Describe your experience with Spring Boot microservices in production", questionType: "Text Box", isMandatory: true, answerOption: {}, prefillData: [] },
];
// Naukri's limit on a typed answer, which the questionnaire never states (the live one refused a long guess, 14 Dec).
const MOCK_MAX_TEXT = 40;
const questionnaireJob = (jobId: string) => ({ jobId, isCustom: true, questionnaire: QUESTIONNAIRE, companyName: "Mock", jobTitle: "Mock" });

export function mockDirectApply(body: { strJobsarr?: string[]; applyData?: Record<string, unknown> & { answers?: string[] }; qupData?: { customJobs?: unknown } }, flow: string): { status: number; json: unknown; record: string[] | null } {
  const jobId = body.strJobsarr?.[0] ?? "mock";
  if (flow === "refuse") return { status: 406, json: { message: "recaptcha required" }, record: null };
  if (flow === "flaky" && !flaked.has(`apply:${jobId}`)) {
    flaked.add(`apply:${jobId}`);
    return { status: 504, json: null, record: null };
  }
  if (flow === "applied") return { status: 200, json: appliedReply(jobId, 409001), record: null };
  // #custom: the employer's questionnaire (14 Dec, a live apply): without the first reply's qup.customJobs back as
  // qupData, Naukri answers with the questionnaire again instead of applying.
  if (body.applyData && flow === "custom" && !body.qupData?.customJobs) {
    return { status: 200, json: { statusCode: 0, jobs: [{ jobId, isCustom: true, questionnaire: [], companyName: "Mock", jobTitle: "Mock" }], userPrefilledData: {} }, record: null };
  }
  // #qupage: the qup step (14 Dec, Kotak): applyData {jobId: {}} with qupData answers with Naukri's own page and no
  // verdict; the apply sent once more then applies with the chat's answers. #redirect: the employer's questionnaire,
  // which the page finishes on its own page (applyRedirectUrl); a plain apply only sends the questionnaire again.
  if (flow === "qupage" && body.applyData && body.qupData?.customJobs) {
    return { status: 200, json: { statusCode: 0, applyRedirectUrl: `/mnjuser/qup?strJobsarr=${jobId}`, ncFlow: false, flowType: "qup" }, record: null };
  }
  if (flow === "qupage" && !body.applyData && finished.has(jobId)) {
    const answers = finished.get(jobId)!;
    finished.delete(jobId);
    return { status: 200, json: appliedReply(jobId, 200), record: answers };
  }
  // #redirect (a chat, then the questionnaire) and #qform (the questionnaire alone): applied when every mandatory
  // question comes back in applyData { <jobId>: { answers } }, choices as option keys; else the questionnaire again.
  if (flow === "redirect" || flow === "qform") {
    const given = (body.applyData?.[jobId] as { answers?: Record<string, unknown> } | undefined)?.answers;
    if (given) {
      const long = Object.entries(given).filter(([, value]) => typeof value === "string" && value.length > MOCK_MAX_TEXT);
      if (long.length > 0) return { status: 200, json: { statusCode: 0, jobs: [{ jobId, isCustom: true, validationError: long.map(([field]) => ({ field, customErrorCode: 289, message: "The entered length exceeds the max allowed length." })) }], applyRedirectUrl: `/mnjuser/questionnaire?jobId=${jobId}` }, record: null };
      const complete = QUESTIONNAIRE.every((question) => !question.isMandatory || given[question.questionId] !== undefined) && JSON.stringify(given["101"]) === JSON.stringify(["1"]);
      if (complete) return { status: 200, json: appliedReply(jobId, 200), record: QUESTIONNAIRE.map((question) => [given[question.questionId] ?? ""].flat().join("+")) };
    }
    if (flow === "qform" || finished.has(jobId)) {
      return { status: 200, json: { statusCode: 0, jobs: [questionnaireJob(jobId)], applyRedirectUrl: `/mnjuser/questionnaire?jobId=${jobId}` }, record: null };
    }
  }
  if (body.applyData) return { status: 200, json: appliedReply(jobId, 200), record: body.applyData.answers ?? [] };
  if (flow === "instant") return { status: 200, json: appliedReply(jobId, 200), record: [] };
  const conversation = `mock-${jobId}-${Math.random().toString(36).slice(2, 10)}`;
  chats.set(conversation, { flow, answers: [], jobId });
  const extra = flow === "custom" || flow === "qupage" ? { qup: { customJobs: [jobId] } } : flow === "redirect" ? { applyRedirectUrl: `/mnjuser/questionnaire?jobId=${jobId}` } : {};
  if (flow === "redirect") return { status: 200, json: { jobs: [questionnaireJob(jobId)], chatbotResponse: { currentConversationName: conversation, ...mockBotQuestion(0) }, ...extra }, record: null };
  return { status: 200, json: { jobs: [{ jobId, status: 200 }], chatbotResponse: { currentConversationName: conversation, ...mockBotQuestion(0) }, ...extra }, record: null };
}

/** The chat bot for the direct path: keeps the answer, sends the next question, and after the last, the apply's data. */
export function mockDirectRespond(conversation: string, input: MockBotInput): { status: number; json: unknown } {
  const chat = chats.get(conversation);
  if (!chat) return { status: 400, json: { message: "no such conversation" } };
  if (chat.flow === "flaky" && chats.get(conversation) && !flaked.has(`respond:${chat.jobId}`)) {
    flaked.add(`respond:${chat.jobId}`);
    return { status: 504, json: null };
  }
  chat.answers.push((input.text ?? []).join(", "));
  const count = ["chat", "custom", "qupage", "redirect", "flaky"].includes(chat.flow) ? 3 : MOCK_NAUKRI_QUESTIONS.length;
  if (chat.answers.length < count) return { status: 200, json: mockBotQuestion(chat.answers.length) };
  chats.delete(conversation);
  if (chat.flow === "qupage" || chat.flow === "redirect") {
    // These chats end with no applyData (the live ones did); Naukri keeps the answers with the job.
    finished.set(chat.jobId, chat.answers);
    return { status: 200, json: { speechResponse: [{ type: "text", response: "Thank you for your responses." }], options: [], input: null } };
  }
  return { status: 200, json: { speechResponse: [{ type: "text", response: "Thank you for your responses." }], options: [], input: null, otherParms: { applyData: { answers: chat.answers } } } };
}

const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** The page. `services`: the origin and prefix the two services live under ("" on the app, naukri.com in tests). */
export function mockNaukriHtml(options: { jobId: string; services: string; title?: string }) {
  const config = JSON.stringify({ jobId: options.jobId, apply: `${options.services}${APPLY_PATH}`, respond: `${options.services}${RESPOND_PATH}`, questions: MOCK_NAUKRI_QUESTIONS }).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(options.title ?? "Java Full Stack Developer")} - Bengaluru - Mock Naukri</title>
<style>
body{font-family:system-ui,sans-serif;margin:0;padding:24px;color:#111}
.d-none{display:none}
button{font:inherit;padding:8px 18px;border-radius:20px;border:1px solid #275df5;background:#275df5;color:#fff;cursor:pointer}
.chatbot_Drawer{position:fixed;right:0;top:0;width:min(472px,100%);height:100%;background:#fff;box-shadow:0 2px 14px rgba(0,0,0,.1);overflow:auto}
.chatbot_DrawerContentWrapper{display:flex;flex-direction:column;height:100%;padding:16px;box-sizing:border-box}
.chatbot_MessageContainer{flex:1}
.list{list-style:none;padding:0;margin:0}
.botMsg{background:#f1f4fa;border-radius:12px;padding:8px 12px;margin:6px 0;max-width:85%}
.chipMsg{background:#275df5;color:#fff;border-radius:12px;padding:8px 12px;margin:6px 0 6px auto;width:fit-content}
.chatbot_Chip{display:inline-block;border:1px solid #275df5;border-radius:16px;padding:6px 12px;margin:4px;cursor:pointer}
.textArea{border:1px solid #ccc;border-radius:8px;min-height:24px;padding:8px}
.dob__input{width:64px;margin-right:6px}
.sendMsg{display:inline-block;margin-top:12px;padding:8px 18px;border-radius:20px;background:#275df5;color:#fff;cursor:pointer}
</style>
</head>
<body>
<header><a id="login_Layer" class="nI-gNb-lg-rg__login d-none">Login</a><span id="header-auth" class="d-none"><a class="login">Login</a> <a class="register">Register</a></span></header>
<main>
  <p>Mock Naukri, for test profiles and automated tests. Nothing here reaches Naukri or an employer.</p>
  <h1>${escape(options.title ?? "Java Full Stack Developer")}</h1>
  <div id="buttons"></div>
</main>
<script>
const CONFIG = ${config};
const flow = location.hash.slice(1) || "questions";
const buttons = document.getElementById("buttons");
const markApplied = () => { buttons.innerHTML = '<span id="already-applied" class="already-applied">Applied</span>'; };
if (flow === "signedout") document.getElementById("login_Layer").classList.remove("d-none");
if (flow === "signedout-google") {
  document.getElementById("header-auth").classList.remove("d-none");
  buttons.innerHTML = '<button class="google-login">Continue with Google</button>';
} else if (flow === "applied") markApplied();
else if (flow === "company") buttons.innerHTML = '<button id="company-site-button" class="company-site-button">Apply on company site</button>';
else buttons.innerHTML = '<button id="apply-button" class="apply-button">Apply</button>';

const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
const QUESTIONS = CONFIG.questions;
let step = 0;
let id = 0;
const answers = [];
const list = () => document.querySelector("ul[id^='chatList_']");
const footer = () => document.getElementById("footer");

function openDrawer() {
  const drawer = document.createElement("div");
  drawer.className = "chatbot_Drawer chatbot_right";
  drawer.innerHTML = "<div class='chatbot_DrawerContentWrapper'><div class='chatbot_MessageContainer' id='msgs'><ul class='list' id='chatList_1'></ul><div id='footer'></div></div>" +
    "<div id='sendMsgbtn_container_2' class='sendMsgbtn_container'><div id='sendMsg_2' class='send'><div class='sendMsg' tabindex='0'>Save</div></div></div></div>";
  document.body.appendChild(drawer);
  drawer.querySelector(".sendMsg").addEventListener("click", save);
}

function say(cls, html) {
  const li = document.createElement("li");
  li.className = cls + " chatbot_ListItem";
  li.innerHTML = html;
  list().appendChild(li);
}
const esc = (text) => String(text).replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const botSays = (texts) => texts.forEach((text) => say("botItem", "<div class='botMsg msg '><div><span>" + esc(text) + "</span></div></div>"));
const userSays = (text) => say("userItem", "<div class='chipMsg'><span>" + esc(text) + "</span></div>");

function render(question) {
  botSays(question.text);
  id += 1;
  let html = "";
  if (question.kind === "radio") {
    html = "<div class='singleselect-radiobutton-container'>" + question.options.map((o, i) =>
      "<div class='ssrc__radio-btn-container'><input type='radio' id='r" + id + i + "' name='radio-button' value='" + esc(o) + "' class='ssrc__radio'><label for='r" + id + i + "' class='ssrc__label'>" + esc(o) + "</label><br></div>").join("") + "</div>";
  } else if (question.kind === "chips") {
    html = "<div class='chatbot_Chips chatbot_ChipsInRow' id='chips" + id + "'>" + question.options.map((o, i) => "<div id='chip" + id + i + "' class='chatbot_Chip chipInRow chipItem'><span>" + esc(o) + "</span></div>").join("") + "</div>";
  } else if (question.kind === "dob") {
    html = "<div class='dob__container'><div class='dob__input-container'><input class='dob__input day' placeholder='DD'><input class='dob__input month' placeholder='MM'><input class='dob__input year' placeholder='YYYY'></div></div>";
  } else {
    html = "<div class='chatbot_InputContainer'><div class='textAreaWrapper'><div id='userInput_" + id + "' class='textArea' contenteditable='true' data-placeholder='Type message here...'></div></div></div>";
  }
  footer().innerHTML = html;
  footer().querySelectorAll(".chatbot_Chip").forEach((chip) => chip.addEventListener("click", () => send(chip.innerText.trim())));
}

function currentAnswer() {
  const radio = footer().querySelector(".ssrc__radio:checked");
  if (radio) return radio.value;
  const day = footer().querySelector(".dob__input.day");
  if (day) {
    const value = (selector) => footer().querySelector(selector).value.trim();
    return value(".day") && value(".month") && value(".year") ? value(".day") + "/" + value(".month") + "/" + value(".year") : "";
  }
  const text = footer().querySelector(".textArea");
  return text ? text.innerText.trim() : "";
}

function save() {
  const value = currentAnswer();
  if (value) send(value);
}

async function send(value) {
  userSays(value);
  answers.push(value);
  window.__answers = answers.slice();
  footer().innerHTML = "";
  await post(CONFIG.respond, { input: value, step });
  step += 1;
  if (step < QUESTIONS.length) {
    setTimeout(() => render(QUESTIONS[step]), 150);
    return;
  }
  botSays(["Thank you for your responses."]);
  setTimeout(async () => {
    const done = await post(CONFIG.apply, { strJobsarr: [CONFIG.jobId], applyData: { answers } });
    document.querySelector(".chatbot_Drawer").remove();
    if (done.jobs && done.jobs[0] && done.jobs[0].status === 200) markApplied();
  }, 200);
}

const apply = document.getElementById("apply-button");
if (apply) {
  apply.addEventListener("click", async () => {
    const res = await fetch(CONFIG.apply + (flow === "instant" ? "?instant=1" : flow === "refuse" ? "?refuse=1" : ""), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ strJobsarr: [CONFIG.jobId] }) });
    if (!res.ok) return;
    const reply = await res.json();
    if (reply.chatbotResponse) {
      openDrawer();
      setTimeout(() => render(QUESTIONS[0]), 150);
    } else if (reply.jobs && reply.jobs[0] && reply.jobs[0].status === 200) {
      markApplied();
    }
  });
}
</script>
</body>
</html>`;
}
