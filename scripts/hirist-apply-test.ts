// K19 (docs/hirist/TASKS.md#k19): Hirist's apply adapter, offline, against a page laid out like Hirist's job and screening pages.
//
// npx tsx scripts/hirist-apply-test.ts
//   No Hirist, no proxy: a local Chromium opens pages served at Hirist's own addresses (routed, nothing leaves this machine)
//   with what the signed-in probes read on 28 Nov: a job page with an "Apply" button, the page's own detail call, a screening
//   page whose questions come from the questionnaire call ("Next" disabled until the mandatory ones are answered), and an
//   apply call whose path is a guess (the adapter counts any non-read call with "apply" in its path). Made-up jobs only.
import { chromium, type Page } from "playwright";
import { NeedsAnswerError, NotSentError } from "../src/modules/apply/adapter";
import { askedOf, hiristApply } from "../src/modules/apply/sites/hiristApply";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

type Mode = {
  header?: string; // extra header buttons: "Login" for signed out
  button?: string; // the job page's button: "Apply" | "Applied"
  detail?: Record<string, unknown>;
  screening?: boolean; // Apply opens the screening page
  form?: boolean; // Apply opens a one-page form of radios, checkboxes and a text area (29 Nov, CarDekho)
  applyStatus?: number; // the apply call's answer (200 sent)
  gap?: boolean; // Apply opens Hirist's "Functional area required!" modal (a profile field missing)
  wizard?: boolean;
  nudge?: boolean; // Hirist's once-a-day nudge: the first press shows it and remembers, the next goes through // Apply opens Hirist's profile-setup wizard (an incomplete Hirist profile)
};

const QUESTIONNAIRE = {
  data: [
    {
      name: "screening",
      sections: [
        {
          questions: [
            { question: "How many years of experience do you have in SAP LE?", mandatory: true, type: 4, answerOptions: null },
            { question: "What is your notice period?", mandatory: true, type: 1, answerOptions: [""] },
          ],
        },
      ],
    },
  ],
  status: 2,
};

const FORM_QUESTIONNAIRE = {
  data: [
    {
      name: "screening",
      sections: [
        {
          questions: [
            { question: "Have you developed a RAG pipeline?", mandatory: true, type: 1, answerOptions: [""] },
            { question: "Which of the following technologies have you worked with hands-on?", mandatory: true, type: 2, answerOptions: [""] },
            { question: "What is the notice period you are required to serve?", mandatory: true, type: 4, answerOptions: null },
          ],
        },
      ],
    },
  ],
  status: 2,
};

// As CarDekho's screening page (29 Nov): numbered wording with the red "*" in a child, native radios and checkboxes in
// their labels, a text area, and one Next for the whole page.
const FORM_HTML =
  '<p>1. Have you developed a RAG pipeline?<span class="req">*</span></p><label><input type="radio" name="q1"> Yes</label><label><input type="radio" name="q1"> No</label>' +
  '<p>2. Which of the following technologies have you worked with hands-on?<span class="req">*</span></p><label><input type="checkbox" class="c"> LangChain</label><label><input type="checkbox" class="c"> FAISS</label><label><input type="checkbox" class="c"> Pinecone</label>' +
  '<p>3. What is the notice period you are required to serve?<span class="req">*</span></p><textarea placeholder="Enter your answer"></textarea>' +
  '<button id="next" disabled>Next</button>';

const JOB_PAGE = (mode: Mode) => `<!doctype html><html><body>
<header>${mode.header ?? ""}<button>Follow-up</button></header>
<main id="app"><h1>Senior Engineer</h1><button class="a1">${mode.button ?? "Apply"}</button><button class="a2">${mode.button ?? "Apply"}</button></main>
<script>
  const CORS = "https://gladiator.hirist.tech";
  fetch(CORS + "/job/detail?jobcode=1").catch(() => {});
  // Hirist's page learns the user's profile a moment after its Apply button shows; a press before that gets the missing-field modal.
  let profileReady = false;
  setTimeout(() => fetch(CORS + "/user/profile?apply=true").then(() => { profileReady = true; }).catch(() => {}), 1500);
  const app = document.getElementById("app");
  const post = () => fetch(CORS + "/job/apply", { method: "POST", body: "{}" }).then(() => { app.querySelectorAll("button").forEach((b) => (b.textContent = "Applied")); }).catch(() => {});
  document.querySelectorAll(".a1, .a2").forEach((button) => (button.onclick = () => {
    if (button.textContent !== "Apply") return;
    if (!profileReady) { app.insertAdjacentHTML("beforeend", '<div><h3>Functional area required!</h3><button>Update Profile</button></div>'); return; }
    if (${mode.nudge ? "true" : "false"} && !localStorage.getItem("functionalAreaModalLastShown")) {
      localStorage.setItem("functionalAreaModalLastShown", String(Date.now()));
      // As on Hirist: its Apply buttons stay on their spinner after the nudge.
      document.querySelectorAll(".a1, .a2").forEach((b) => (b.textContent = ""));
      app.insertAdjacentHTML("beforeend", '<div id="nudge" role="dialog"><h3>Functional area required!</h3><p>Please update your functional area to help us show better job recommendations</p><button>Update Profile</button></div>');
      document.addEventListener("keydown", (e) => { if (e.key === "Escape") { const n = document.getElementById("nudge"); if (n) n.remove(); } });
      return;
    }
    if (${mode.gap ? "true" : "false"}) { app.insertAdjacentHTML("beforeend", '<div><h3>Functional area required!</h3><p>Please update your functional area to help us show better job recommendations.</p><button>Update Profile</button></div>'); return; }
    if (${mode.wizard ? "true" : "false"}) { app.innerHTML = '<h2>Please fill in your Personal Details</h2><button>Save & Next</button>'; return; }
    if (${mode.form ? "true" : "false"}) {
      history.pushState({}, "", "/job/1/screening");
      fetch("https://assessmentapi.hirist.tech/v1/questionnaire?associationPublished=1").catch(() => {});
      app.innerHTML = ${JSON.stringify(FORM_HTML)};
      const next = document.getElementById("next");
      const refresh = () => {
        const radio = app.querySelector("input[name=q1]:checked");
        const boxes = app.querySelectorAll("input.c:checked").length;
        next.disabled = !(radio && radio.parentElement.textContent.trim() === "Yes" && boxes === 2 && app.querySelector("textarea").value.trim());
      };
      app.addEventListener("input", refresh);
      app.addEventListener("change", refresh);
      next.onclick = post;
      return;
    }
    if (${mode.screening ? "true" : "false"}) {
      history.pushState({}, "", "/job/1/screening");
      fetch("https://assessmentapi.hirist.tech/v1/questionnaire?associationPublished=1").catch(() => {});
      app.innerHTML = '<p>How many years of experience do you have in SAP LE?</p><textarea placeholder="Enter your answer"></textarea>'
        + '<p>What is your notice period?</p><div><button class="o">Immediately Available</button><button class="o">1 month</button><button class="o">2 month</button></div>'
        + '<button id="next" disabled>Next</button>';
      const next = document.getElementById("next");
      const area = app.querySelector("textarea");
      let picked = false;
      const refresh = () => { next.disabled = !(area.value.trim() && picked); };
      area.oninput = refresh;
      app.querySelectorAll(".o").forEach((o) => (o.onclick = () => { picked = true; refresh(); }));
      next.onclick = post;
    } else post();
  }));
</script></body></html>`;

async function open(mode: Mode) {
  const browser = await chromium.launch({ headless: true, args: ["--disable-gpu", "--disable-dev-shm-usage"] });
  const context = await browser.newContext();
  const cors = { "access-control-allow-origin": "*" };
  await context.route("https://www.hirist.tech/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: JOB_PAGE(mode) }));
  await context.route("https://gladiator.hirist.tech/job/detail**", (route) => route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: JSON.stringify({ data: { id: 1, hasExpired: false, permanentlyRemoved: false, applyUrl: "", ...mode.detail } }) }));
  await context.route("https://gladiator.hirist.tech/user/profile**", (route) => route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: JSON.stringify({ id: 1, functionalArea: { id: 1, name: "Software Developer" } }) }));
  await context.route("https://assessmentapi.hirist.tech/**", (route) => route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: JSON.stringify(mode.form ? FORM_QUESTIONNAIRE : QUESTIONNAIRE) }));
  let presses = 0;
  await context.route("https://gladiator.hirist.tech/job/apply", (route) => {
    presses += 1;
    return route.fulfill({ status: mode.applyStatus ?? 200, contentType: "application/json", headers: cors, body: JSON.stringify({ message: "ok" }) });
  });
  const page = await context.newPage();
  await page.goto("https://www.hirist.tech/j/senior-engineer-1", { waitUntil: "domcontentloaded" });
  return { browser, page, presses: () => presses };
}

async function run<T>(mode: Mode, body: (page: Page, presses: () => number) => Promise<T>) {
  const { browser, page, presses } = await open(mode);
  try {
    return await body(page, presses);
  } finally {
    await browser.close();
  }
}

(async () => {
  // The questionnaire as Hirist sends it, in its own order.
  const asked = askedOf(QUESTIONNAIRE);
  check("the questionnaire's questions are read in order, with whether each is mandatory", asked.length === 2 && asked[0].question.startsWith("How many years") && asked[0].mandatory && asked[1].options.length === 0 && asked[1].mandatory, JSON.stringify(asked.map((q) => q.question.slice(0, 20))));

  // 1. The job page's states.
  await run({}, async (page) => {
    const read = await hiristApply.readJobPage(page);
    check("a job page with an Apply button: apply", read.kind === "state" && read.state === "apply", JSON.stringify(read));
  });
  await run({ button: "Applied" }, async (page) => {
    const read = await hiristApply.readJobPage(page);
    check("a job page that says Applied: already applied", read.kind === "state" && read.state === "already_applied", JSON.stringify(read));
  });
  await run({ detail: { hasExpired: true } }, async (page) => {
    const read = await hiristApply.readJobPage(page);
    check("an expired job: expired", read.kind === "state" && read.state === "expired", JSON.stringify(read));
  });
  await run({ detail: { applyUrl: "https://careers.example.test/apply/1" } }, async (page) => {
    const read = await hiristApply.readJobPage(page);
    check("a job that applies on the company's own site: company_site", read.kind === "state" && read.state === "company_site", JSON.stringify(read));
  });
  await run({ header: "<button>Login</button><button>Register</button>" }, async (page) => {
    const read = await hiristApply.readJobPage(page);
    check("the job page signed out (Login in the header): stops as needs_signin", read.kind === "stop" && read.stop === "needs_signin", JSON.stringify(read));
  });

  // 2. A job with no questions applies at once; sent is read from Hirist's own apply reply.
  await run({}, async (page, presses) => {
    const watch = hiristApply.newWatch(page, "1");
    const step = await hiristApply.pressApply(page, watch);
    check("Apply on a job without questions: sent, from the apply call's own answer", step.kind === "sent" && /answered 200/.test(step.evidence) && presses() === 1, JSON.stringify(step));
    watch.stop();
  });
  await run({ applyStatus: 500 }, async (page) => {
    const watch = hiristApply.newWatch(page, "1");
    const step = await hiristApply.pressApply(page, watch);
    check("an apply call that fails is unclear, never sent", step.kind === "unclear" && /500/.test(step.detail), JSON.stringify(step));
    watch.stop();
  });

  // 2a. The profile is learned a moment after the button shows: the press waits for it, so it is not met with the modal.
  await run({}, async (page, presses) => {
    const watch = hiristApply.newWatch(page, "1");
    await hiristApply.readJobPage(page);
    const step = await hiristApply.pressApply(page, watch);
    check("a press right after the page loads waits for the profile call and sends (no false modal)", step.kind === "sent" && presses() === 1, JSON.stringify(step).slice(0, 120));
    watch.stop();
  });

  // 2c. Hirist's once-a-day nudge: closed as a person closes it, Apply pressed again, sent.
  await run({ nudge: true }, async (page, presses) => {
    const watch = hiristApply.newWatch(page, "1");
    await hiristApply.readJobPage(page);
    const step = await hiristApply.pressApply(page, watch);
    check("the once-a-day nudge is closed and the second press sends (the page's own rule)", step.kind === "sent" && presses() === 1, JSON.stringify(step).slice(0, 120));
    watch.stop();
  });

  // 2b. Hirist wants the profile finished first: nothing is sent, and the run says why.
  await run({ wizard: true }, async (page, presses) => {
    const watch = hiristApply.newWatch(page, "1");
    let thrown: unknown = null;
    try {
      await hiristApply.pressApply(page, watch);
    } catch (error) {
      thrown = error;
    }
    check("Apply that opens Hirist's profile wizard is not sent, and says to finish the profile", thrown instanceof NotSentError && /profile/i.test((thrown as Error).message) && presses() === 0, thrown instanceof Error ? thrown.message.slice(0, 80) : "no error");
    watch.stop();
  });

  await run({ gap: true }, async (page, presses) => {
    const watch = hiristApply.newWatch(page, "1");
    let thrown: unknown = null;
    try {
      await hiristApply.pressApply(page, watch);
    } catch (error) {
      thrown = error;
    }
    check("Apply that opens Hirist's \"Functional area required!\" modal is not sent, and names the missing field", thrown instanceof NotSentError && /functional area/.test((thrown as Error).message) && presses() === 0, thrown instanceof Error ? thrown.message.slice(0, 90) : "no error");
    watch.stop();
  });

  // 3. A job with screening questions: Apply opens the questions; nothing is sent until the last answer and Next.
  await run({ screening: true }, async (page, presses) => {
    const watch = hiristApply.newWatch(page, "1");
    let step = await hiristApply.pressApply(page, watch);
    check("Apply on a job with questions opens the first one and sends nothing", step.kind === "question" && step.question.field.label.startsWith("How many years") && step.question.field.type === "text" && step.question.field.required && presses() === 0, JSON.stringify(step).slice(0, 160));
    if (step.kind !== "question") return;
    step = await hiristApply.answer(page, watch, step, "6", 1);
    check("a text answer is typed and the next question is the choice, with Hirist's own options", step.kind === "question" && step.question.field.type === "select" && JSON.stringify(step.question.field.options) === JSON.stringify(["Immediately Available", "1 month", "2 month"]) && presses() === 0, JSON.stringify(step).slice(0, 200));
    if (step.kind !== "question") return;
    let refused: unknown = null;
    try {
      await hiristApply.answer(page, watch, step, "6 months", 2);
    } catch (error) {
      refused = error;
    }
    check("an answer that is none of the options asks the user, and sends nothing", refused instanceof NeedsAnswerError && presses() === 0);
    const done = await hiristApply.answer(page, watch, step, "1 month", 2);
    check("the last answer, then the page's own Next: sent, from the apply call's answer", done.kind === "sent" && presses() === 1, JSON.stringify(done));
    watch.stop();
  });

  // 4. A one-page form (29 Nov, CarDekho): a radio question, a checkbox question, a text area, then Next.
  await run({ form: true }, async (page, presses) => {
    const watch = hiristApply.newWatch(page, "1");
    let step = await hiristApply.pressApply(page, watch);
    check("a radio question is a choice of its labels (wording numbered, \"*\" in a child)", step.kind === "question" && step.question.field.type === "select" && JSON.stringify(step.question.field.options) === JSON.stringify(["Yes", "No"]) && presses() === 0, JSON.stringify(step).slice(0, 200));
    if (step.kind !== "question") return;
    step = await hiristApply.answer(page, watch, step, "Yes", 1);
    check("a checkbox question is a multiple choice of its labels", step.kind === "question" && step.question.field.type === "checkbox-group" && JSON.stringify(step.question.field.options) === JSON.stringify(["LangChain", "FAISS", "Pinecone"]), JSON.stringify(step).slice(0, 200));
    if (step.kind !== "question") return;
    step = await hiristApply.answer(page, watch, step, "LangChain, FAISS", 2);
    check("the text area after them is a text question", step.kind === "question" && step.question.field.type === "text" && presses() === 0, JSON.stringify(step).slice(0, 200));
    if (step.kind !== "question") return;
    const done = await hiristApply.answer(page, watch, step, "30 days", 3);
    check("radio, both boxes and the text taken, then Next: sent", done.kind === "sent" && presses() === 1, JSON.stringify(done));
    watch.stop();
  });

  console.log(failed === 0 ? "PASS hirist-apply-test" : `FAIL hirist-apply-test (${failed})`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
