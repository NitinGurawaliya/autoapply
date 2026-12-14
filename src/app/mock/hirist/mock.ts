// The mock Hirist (H3, docs/hirist/TDD.md 13.4): a job page and a screening page laid out as Hirist's own, and Hirist's two
// APIs behind them, its job API (gladiator.hirist.com) under /mock/hirist/gladiator and its screening API
// (assessmentapi.hirist.com/v1) under /mock/hirist/assessment/v1, answering as Hirist's do (read from its page's code, 14
// Dec). What test profiles and the smokes apply on instead of Hirist: the direct path talks to the APIs, the window path
// (modules/apply/sites/hiristApply.ts) presses the page, whose own script calls the same APIs as Hirist's page does.
//
// The flow is the URL's ?flow=: instant (no screening), screening (three questions), ask (a question only the user can
// answer), kind (a question type the direct path does not handle; Hirist's page shows no control for it), applied (the
// user applied themselves), profile (an incomplete profile: the apply is refused, the page opens Hirist's profile wizard),
// renew (the session needs Hirist's refresh first), flaky (the first apply gets no answer, though Hirist took it), check
// (Hirist asks for a check), signedout (the session is gone), taken (as live on 14 Dec: Hirist applies when it takes the
// screening answers, then refuses "screening done" with JOB_ALREADY_APPLIED). The page's job is ?job=<id>.

export const MOCK_HIRIST_PATH = "/mock/hirist";
export const MOCK_TOKEN = "mock-hirist-token";
export const MOCK_SEEKER = 4242;

type Question = { id: number; question: string; type: number; mandatory: boolean; answerOptions?: string[]; identifier?: string };

const SCREENING: Question[] = [
  { id: 1, question: "Are you willing to relocate to Bengaluru?", type: 3, mandatory: true },
  { id: 2, question: "What is your current salary (in lakhs)?", type: 7, mandatory: true, identifier: "current_salary" },
  { id: 3, question: "What is your notice period?", type: 2, mandatory: true, answerOptions: ["Immediate", "15 Days", "1 Month", "2 Months"], identifier: "notice_period" },
];
const QUESTIONS: Record<string, Question[]> = {
  screening: SCREENING,
  taken: SCREENING,
  ask: [SCREENING[0], { id: 9, question: "What is your date of birth?", type: 4, mandatory: true }],
  kind: [{ id: 5, question: "Record a short video about yourself", type: 6, mandatory: true }],
};

/** One session's state (the direct path's run, or one page): told apart by the x-mock-run header, as cookies would. */
export type MockHiristRun = { renewed: boolean; signedIn: boolean; answered: boolean; assessed: boolean; applies: number };
export const newMockHiristRun = (): MockHiristRun => ({ renewed: false, signedIn: false, answered: false, assessed: false, applies: 0 });
/** What Hirist knows across sessions: the jobs this user has applied to, whichever path sent them. */
export type MockHiristStore = { applied: Set<string> };
export const newMockHiristStore = (): MockHiristStore => ({ applied: new Set() });

export type MockHiristRequest = { run: MockHiristRun; store: MockHiristStore; method: string; path: string; flow: string; query: URLSearchParams; body: unknown };
export type MockHiristReply = { status: number; json: unknown; sent?: { kind: "apply" } | { kind: "answers"; answers: unknown[] } };

const fail = (status: number, name: string, message: string, code?: string): MockHiristReply => ({ status, json: { error: { name, message, statusCode: status, ...(code ? { code } : {}) } } });

/** Whether a GET under /mock/hirist is one of the pages (the job page, its screening page), not an API. */
export function isMockHiristPage(path: string) {
  return path === "" || path === "/" || /^\/job\//.test(path);
}

/** Hirist's answer to one API request. `path` is the part after /mock/hirist, e.g. /gladiator/job/apply. */
export function mockHirist({ run, store, method, path, flow, query, body }: MockHiristRequest): MockHiristReply {
  const record = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const job = (query.get("jobcode") ?? query.get("associationPublished") ?? "").slice(0, 40);
  const applied = flow === "applied" || store.applied.has(job);
  switch (`${method} ${path}`) {
    case "GET /gladiator/auth/validate":
      if (flow === "signedout") return fail(401, "UNAUTHORIZED", "Unauthorized");
      if (flow === "renew" && !run.renewed) return fail(406, "TOKEN_EXPIRED", "Token expired");
      return { status: 200, json: { token: MOCK_TOKEN, seekerId: MOCK_SEEKER, type: "j" } };
    case "GET /gladiator/auth/refresh":
      run.renewed = true;
      return { status: 200, json: { success: true } };
    case "GET /gladiator/job/detail":
      return { status: 200, json: { data: { id: Number(job) || job, title: "Java Full Stack Developer", hasExpired: false, permanentlyRemoved: false, applied } } };
    case "GET /gladiator/user/profile":
      return { status: 200, json: { id: MOCK_SEEKER, functionalArea: { id: 3, name: "Software Developer" }, completeness: { profileStatus: flow === "profile" ? 0 : 1 } } };
    case "POST /assessment/v1/login":
      if (record.token !== MOCK_TOKEN || record.userId !== MOCK_SEEKER || record.type !== "j") return fail(400, "BAD_LOGIN", "Invalid login");
      run.signedIn = true;
      return { status: 200, json: { success: true } };
    case "GET /assessment/v1/questionnaire": {
      if (!run.signedIn) return fail(400, "NO_LOGIN", "Login first");
      if (flow === "check") return fail(403, "FORBIDDEN", "Forbidden", "FORBIDDEN");
      const questions = QUESTIONS[flow];
      return { status: 200, json: { data: questions ? [{ id: "qn-mock", sections: [{ id: 0, questions }] }] : [] } };
    }
    case "POST /assessment/v1/questionResponse": {
      const questions = QUESTIONS[flow] ?? [];
      const sections = Array.isArray(record.sections) ? (record.sections as Array<{ questions?: Array<{ id?: unknown; answer?: unknown }> }>) : [];
      const answers = sections[0]?.questions ?? [];
      const complete = record.questionnaireId === "qn-mock" && record.seeker === MOCK_SEEKER && record.profileUpdateCheckbox === 0 && questions.every((question) => answers.some((answer) => answer.id === question.id && answer.answer !== undefined && answer.answer !== ""));
      if (!complete || run.answered) return fail(400, "INVALID_RESPONSE", "Invalid response");
      run.answered = true;
      if (flow === "taken") store.applied.add(String(record.associationPublished ?? ""));
      return { status: 200, json: { success: true }, sent: { kind: "answers", answers } };
    }
    case "POST /gladiator/job/assessment_complete":
      if (!run.answered) return fail(400, "ASSESSMENT_PENDING", "Assessment pending");
      if (applied) return fail(400, "JOB_ALREADY_APPLIED", "You have already applied to this job");
      run.assessed = true;
      return { status: 200, json: { success: true } };
    case "POST /gladiator/job/apply": {
      run.applies += 1;
      if (applied) return fail(400, "JOB_ALREADY_APPLIED", "You have already applied to this job");
      if (flow === "profile") return fail(400, "PROFILE_INCOMPLETE", "Please complete your profile to apply");
      if (QUESTIONS[flow] && !run.assessed) return fail(400, "ASSESSMENT_PENDING", "Please complete the screening first");
      store.applied.add(job);
      // The first apply gets no answer, but Hirist took it: the next is "already applied".
      if (flow === "flaky" && run.applies === 1) return { status: 504, json: null, sent: { kind: "apply" } };
      return { status: 200, json: { message: "Job Applied Successfully" }, sent: { kind: "apply" } };
    }
    default:
      return fail(404, "NOT_FOUND", "Not found");
  }
}

/**
 * The job page, and its screening page at /job/<id>/screening, laid out as Hirist's (its screening widget's own
 * markup, chunk 2958: "N." and the wording, Yes/No and choices as radios with their labels, notice period as pills,
 * Multi as checkboxes, Short and Long as text areas, Numeric as a number box, one Next). Its script calls the APIs as
 * Hirist's page does: the session check on load, the job's record and the user's profile, and on Apply the screening
 * sign-in and questions, then the answers, the screening done and the apply; a 406 renews with Hirist's refresh.
 */
export function mockHiristHtml({ jobId, flow }: { jobId: string; flow: string }) {
  const config = JSON.stringify({ base: MOCK_HIRIST_PATH, job: jobId.replace(/[^\w-]/g, "").slice(0, 40), flow: flow.replace(/[^\w-]/g, "").slice(0, 20) });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Java Full Stack Developer - Mock Hirist</title>
<style>body{font-family:sans-serif;margin:24px}button{margin:4px;padding:6px 14px}.mandatory-question:after{content:" *";color:red}.question-text{display:flex;gap:4px;margin-top:16px}.pill.on{background:#155d9a;color:#fff}</style></head>
<body><header><strong>hirist</strong> <button type="button">Follow-up</button></header>
<main id="app"><h1>Java Full Stack Developer</h1><p>Mock Hirist Co · Bengaluru · 1-3 yrs</p><div id="actions"></div></main>
<script>
const C = ${config};
let run = sessionStorage.getItem("mock-hirist-run");
if (!run) { run = String(Date.now()) + Math.random().toString(36).slice(2); sessionStorage.setItem("mock-hirist-run", run); }
const app = document.getElementById("app");
const actions = document.getElementById("actions");
let session = null;
let profileReady = false;
async function api(method, path, body, renewed) {
  const url = C.base + path + (path.includes("?") ? "&" : "?") + "flow=" + C.flow;
  const res = await fetch(url, { method, headers: { "content-type": "application/json", "x-mock-run": run }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (res.status === 406 && !renewed && path.startsWith("/gladiator")) {
    await fetch(C.base + "/gladiator/auth/refresh?flow=" + C.flow, { headers: { "x-mock-run": run } });
    return api(method, path, body, true);
  }
  return { status: res.status, json: await res.json().catch(() => null) };
}
function buttons(label) {
  actions.innerHTML = "";
  for (let i = 0; i < 2; i++) { const b = document.createElement("button"); b.type = "button"; b.className = "apply-button"; b.textContent = label; b.onclick = press; actions.appendChild(b); }
}
async function load() {
  const valid = await api("GET", "/gladiator/auth/validate");
  if (valid.status !== 200) { document.querySelector("header").insertAdjacentHTML("beforeend", '<button type="button">Login</button><button type="button">Register</button>'); return; }
  session = valid.json;
  const detail = await api("GET", "/gladiator/job/detail?jobcode=" + C.job);
  buttons(detail.json && detail.json.data && detail.json.data.applied ? "Applied" : "Apply");
  setTimeout(() => api("GET", "/gladiator/user/profile?apply=true").then((r) => { profileReady = r.status === 200; window.mockProfile = r.json; }), 800);
}
async function sendApply() {
  const r = await api("POST", "/gladiator/job/apply?jobcode=" + C.job, {});
  if (r.status >= 200 && r.status < 300) {
    history.pushState({}, "", C.base + "/job/applied?jobId=" + C.job);
    app.innerHTML = "<h2>Your application has been submitted successfully!</h2>";
  } else {
    const message = r.json && r.json.error ? r.json.error.message : "Something went wrong";
    app.insertAdjacentHTML("beforeend", '<p role="alert">' + message.replace(/[<>&]/g, "") + "</p>");
  }
}
async function press(event) {
  if (event.currentTarget.textContent !== "Apply" || !profileReady) return;
  if (C.flow === "check") { app.insertAdjacentHTML("beforeend", '<iframe title="recaptcha challenge" src="' + C.base + '/recaptcha/api2/bframe"></iframe>'); return; }
  // Desktop checks the profile on the page (its completeness), before any call: an incomplete one opens the wizard.
  if (window.mockProfile && window.mockProfile.completeness && window.mockProfile.completeness.profileStatus === 0) { app.innerHTML = "<h2>Please fill in your Personal Details</h2><p>Step 1 of 5</p><button type=\\"button\\">Save & Next</button>"; return; }
  await api("POST", "/assessment/v1/login", { userId: session.seekerId, token: session.token, type: "j" });
  const asked = await api("GET", "/assessment/v1/questionnaire?associationPublished=" + C.job + "&invocation=1&seeker=" + session.seekerId);
  const form = asked.json && asked.json.data && asked.json.data[0];
  const questions = form && form.sections && form.sections[0] ? form.sections[0].questions : [];
  if (!questions || questions.length === 0) return sendApply();
  history.pushState({}, "", C.base + "/job/" + C.job + "/screening");
  screening(form.id, questions);
}
function screening(questionnaireId, questions) {
  const values = {};
  let html = "<h2>Screening questions</h2>";
  questions.forEach((q, i) => {
    html += '<div class="screening-question-container"><div class="question-text"><div class="question-num">' + (i + 1) + '. </div><div class="' + (q.mandatory ? "mandatory-question" : "") + '">' + q.question + "</div></div>";
    if (q.type === 3) html += '<div class="answer-options"><input type="radio" id="' + q.id + '-op-yes" name="' + q.id + '" value="0"><label for="' + q.id + '-op-yes">Yes</label><input type="radio" id="' + q.id + '-op-no" name="' + q.id + '" value="1"><label for="' + q.id + '-op-no">No</label></div>';
    else if (q.type === 2 && q.identifier === "notice_period") html += '<div class="answer-options">' + q.answerOptions.map((o, k) => '<button type="button" class="pill" data-q="' + q.id + '" data-k="' + k + '">' + o + "</button>").join("") + "</div>";
    else if (q.type === 2) html += '<div class="answer-options">' + q.answerOptions.map((o, k) => '<input type="radio" id="' + q.id + "-" + k + '" name="' + q.id + '" value="' + k + '"><label for="' + q.id + "-" + k + '">' + o + "</label>").join("") + "</div>";
    else if (q.type === 1) html += '<div class="answer-options">' + q.answerOptions.map((o, k) => '<input type="checkbox" id="' + q.id + "-" + k + '" name="' + q.id + '" value="' + k + '"><label for="' + q.id + "-" + k + '">' + o + "</label>").join("") + "</div>";
    else if (q.type === 4 || q.type === 5) html += '<textarea data-q="' + q.id + '" maxlength="' + (q.type === 4 ? 500 : 2000) + '" placeholder="Write your answer here"></textarea>';
    else if (q.type === 7) html += '<input type="number" min="0" data-q="' + q.id + '" data-max="' + (q.identifier === "current_salary" || q.identifier === "expected_salary" ? 9999.99 : 999999999) + '">';
    html += "</div>";
  });
  html += '<button type="button" id="next" disabled>Next</button>';
  app.innerHTML = html;
  const next = document.getElementById("next");
  const refresh = () => { next.disabled = !questions.every((q) => !q.mandatory || (values[q.id] !== undefined && values[q.id] !== "" && !(Array.isArray(values[q.id]) && values[q.id].length === 0))); };
  app.addEventListener("change", (e) => {
    const t = e.target;
    if (t.type === "radio") values[+t.name] = +t.value;
    if (t.type === "checkbox") values[+t.name] = Array.from(app.querySelectorAll('input[name="' + t.name + '"]:checked')).map((x) => +x.value);
    refresh();
  });
  app.addEventListener("input", (e) => {
    const t = e.target;
    if (t.tagName === "TEXTAREA") values[+t.dataset.q] = t.value;
    // As Hirist's number box: a value over its maximum, or with more than two decimals, is not taken.
    if (t.type === "number") { const v = t.value === "" ? "" : parseFloat(t.value); if (v === "" || (!isNaN(v) && v <= +t.dataset.max && !/\\.\\d{3,}/.test(t.value))) values[+t.dataset.q] = v; else delete values[+t.dataset.q]; }
    refresh();
  });
  app.querySelectorAll(".pill").forEach((b) => (b.onclick = () => { app.querySelectorAll('.pill[data-q="' + b.dataset.q + '"]').forEach((x) => x.classList.remove("on")); b.classList.add("on"); values[+b.dataset.q] = +b.dataset.k; refresh(); }));
  next.onclick = async () => {
    next.disabled = true;
    const answers = questions.filter((q) => values[q.id] !== undefined).map((q) => ({ id: q.id, answer: values[q.id] }));
    const saved = await api("POST", "/assessment/v1/questionResponse", { questionnaireId, seeker: session.seekerId, assessedOn: new Date().toISOString(), associationPublished: Number(C.job) || C.job, invocation: 1, version: 1, sections: [{ id: 0, questions: answers }], profileUpdateCheckbox: 0 });
    if (saved.status !== 200) return;
    await api("POST", "/gladiator/job/assessment_complete?jobcode=" + C.job, {});
    await sendApply();
  };
}
if (/\\/screening$/.test(location.pathname)) location.replace(C.base + "?job=" + C.job + "&flow=" + C.flow);
else load();
</script></body></html>`;
}
