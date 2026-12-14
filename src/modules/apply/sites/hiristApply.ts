import type { Page, Response } from "playwright";
import { customQuestionKey } from "@/modules/answers";
import { NeedsAnswerError, NotSentError } from "../adapter";
import { pageStop } from "./hirist";
import { lakhs } from "./hiristScreening";
import { optionsFor } from "./naukriChat";
import type { JobPageRead, SiteApply, SiteStep, SiteWatch } from "./siteApply";

/**
 * Hirist's own Apply in the user's signed-in window (K19, docs/hirist/TDD.md 4.4): the only Playwright code that presses
 * anything on Hirist. Reads the job page, presses Apply, answers the screening page's questions when the job has any, and
 * says it was sent only from Hirist's own reply to its own page (an apply call that answered 2xx) or from the job page itself
 * showing "Applied". The runner (runner.ts runOnSite) decides every answer and every status.
 *
 * As the signed-in probes saw it (28 Nov, scripts/hirist-apply-probe*.ts, nothing pressed): the job page has an "Apply"
 * button; a job with `assessmentFlags` 0 has no questions, one with 1 opens `/job/<id>/screening`, whose questions come from
 * `assessmentapi.hirist.com/v1/questionnaire` (`{ data: [{ sections: [{ questions: [{ question, mandatory, type,
 * answerOptions }] }] }] }`; free text, one question with buttons such as "Immediately Available") and whose "Next" stays
 * disabled until the mandatory ones are answered. What follows "Next", and the apply call's own path, are read by the
 * watch below and confirmed by the first real apply (K19 Done): until then an answer nothing confirms ends as "unclear", which
 * the runner records as pending verification and never retries.
 */

// Hirist's APIs, or the same APIs of this app's mock Hirist (app/mock/hirist: /mock/hirist/gladiator, /mock/hirist/assessment/v1),
// told apart by their paths there as the Naukri adapter tells its mock's.
const DETAIL_CALL = /(?:gladiator\.hirist\.(?:com|tech)|\/mock\/hirist\/gladiator)\/job\/detail\?/i;
const QUESTIONNAIRE_CALL = /(?:assessmentapi\.hirist\.(?:com|tech)\/v1|\/mock\/hirist\/assessment\/v1)\/questionnaire/i;
const APPLY_HOST = /gladiator\.hirist\.(?:com|tech)/i;
const MOCK_API = /^\/mock\/hirist\/(?:gladiator|assessment)\//;
const APPLY_PATH = /apply/i;
const WAIT_MS = 30_000;

const clean = (text: string) => text.replace(/\s+/g, " ").trim();
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const exact = (text: string) => new RegExp(`^\\s*${escape(text)}\\s*$`, "i");

type ApplyReply = { status: number; path: string; ok: boolean };
type Asked = { question: string; mandatory: boolean; options: string[] };

/**
 * Hirist's own apply calls and its questionnaire, as the page receives them, from the moment Apply is pressed. The apply
 * path is not assumed: any call to Hirist's API that is not a read and has "apply" in its path counts.
 */
export class HiristWatch implements SiteWatch {
  readonly replies: ApplyReply[] = [];
  /** Hirist API calls made since the press that are not reads or that failed, with Hirist's own message: for a failure to say what the page did. */
  readonly calls: string[] = [];
  questions: Asked[] | null = null;
  private readonly onResponse = (response: Response) => {
    const url = new URL(response.url());
    const method = response.request().method();
    if (method !== "GET" && (APPLY_HOST.test(url.host) || url.pathname.startsWith("/mock/hirist/gladiator/")) && APPLY_PATH.test(url.pathname)) {
      this.replies.push({ status: response.status(), path: url.pathname.replace(/[0-9]{4,}/g, "<id>"), ok: response.status() >= 200 && response.status() < 300 });
    }
    // Every Hirist API call since the press, reads too (28 Nov: the first log kept only writes and failures and showed none while
    // the page raised a missing-field modal), except the page's constant background calls.
    if ((/hirist/i.test(url.host) || MOCK_API.test(url.pathname)) && !/audit-uba|^logs\.|chat/.test(url.host) && !/getLatestBlogs|industry|notification|saved-jobs|similarjobs|magic-rank|validate/.test(url.pathname)) {
      const line = `${method} ${response.status()} ${url.pathname.replace(/[0-9]{4,}/g, "<id>")}`;
      void response
        .json()
        .then((json: unknown) => {
          const message = /"message":"([^"]{0,80})"/.exec(JSON.stringify(json) ?? "")?.[1];
          this.calls.push(message ? `${line} "${message.replace(/[0-9]{4,}/g, "<n>")}"` : line);
        })
        .catch(() => this.calls.push(line));
    }
    if (QUESTIONNAIRE_CALL.test(response.url())) {
      void response
        .json()
        .then((json) => {
          const questions = askedOf(json);
          if (questions.length > 0) this.questions = questions;
        })
        .catch(() => undefined);
    }
  };

  constructor(private readonly page: Page) {
    page.on("response", this.onResponse);
  }

  stop() {
    this.page.off("response", this.onResponse);
  }
}

/** The questions of a questionnaire answer, in the order Hirist asks them. */
export function askedOf(json: unknown): Asked[] {
  const root = json as { data?: Array<{ sections?: Array<{ questions?: Array<Record<string, unknown>> }> }> } | null;
  const out: Asked[] = [];
  for (const section of root?.data?.[0]?.sections ?? []) {
    for (const raw of section.questions ?? []) {
      const question = typeof raw.question === "string" ? clean(raw.question) : "";
      if (!question) continue;
      const options = Array.isArray(raw.answerOptions) ? raw.answerOptions.filter((item): item is string => typeof item === "string").map(clean).filter(Boolean) : [];
      out.push({ question, mandatory: raw.mandatory !== false, options });
    }
  }
  return out;
}

const visibleButtons = (page: Page) => page.locator("button:visible");

// The job page asks Hirist for the user's own profile a moment after its Apply button shows, and checks the profile on the press
// (28 Nov: a press made the instant the button appeared got "Functional area required!" with the profile complete, as the
// owner's own browser applied fine). So a press waits until the page's own profile call has answered.
const PROFILE_CALL = /(?:gladiator\.hirist\.(?:com|tech)|\/mock\/hirist\/gladiator)\/user\/profile/i;
const profileSeen = new WeakMap<Page, { answered: boolean }>();
function trackProfile(page: Page) {
  if (profileSeen.has(page)) return;
  const state = { answered: false };
  profileSeen.set(page, state);
  page.on("response", (response) => {
    if (PROFILE_CALL.test(response.url()) && response.status() === 200) state.answered = true;
  });
  // A new document starts the page's loading again.
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) state.answered = false;
  });
}

async function profileLoaded(page: Page) {
  const state = profileSeen.get(page);
  for (let waited = 0; state && !state.answered && waited < 15_000; waited += 300) await page.waitForTimeout(300);
  // The page then settles its own state from the answer.
  await page.waitForTimeout(1500);
}

/** What the job page offers, signed in, before anything is pressed. */
export async function readJobPage(page: Page): Promise<JobPageRead> {
  trackProfile(page);
  // Hirist's own job record again, as the page fetches it: expired, or sent to the company's own site. Each reply is read as it
  // arrives and the first that reads is kept: a reply of the page being navigated away from never finishes reading
  // (response.json() waits for ever), so it must not be waited for.
  const seen: { record: Record<string, unknown> | null } = { record: null };
  const onResponse = (response: Response) => {
    if (!DETAIL_CALL.test(response.url())) return;
    void response
      .json()
      .then((json: { data?: Record<string, unknown> } | null) => {
        seen.record ??= json?.data ?? null;
      })
      .catch(() => undefined);
  };
  page.on("response", onResponse);
  try {
    await page.reload({ waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => undefined);
    for (let waited = 0; !seen.record && waited < 15_000; waited += 300) await page.waitForTimeout(300);
  } finally {
    page.off("response", onResponse);
  }
  const record = seen.record;
  if (record) {
    if (record.hasExpired === true || record.permanentlyRemoved === true) return { kind: "state", state: "expired" };
    if (typeof record.applyUrl === "string" && record.applyUrl.trim()) return { kind: "state", state: "company_site" };
  }
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    // Signed out, the header offers Login and Register; signed in it does not (probe, 28 Nov).
    if ((await visibleButtons(page).filter({ hasText: /^Login$/ }).count().catch(() => 0)) > 0) return { kind: "stop", stop: "needs_signin", detail: "Hirist showed the job signed out" };
    if ((await visibleButtons(page).filter({ hasText: /^(Applied|Already applied)$/i }).count().catch(() => 0)) > 0) return { kind: "state", state: "already_applied" };
    if ((await visibleButtons(page).filter({ hasText: /^Apply$/ }).count().catch(() => 0)) > 0) return { kind: "state", state: "apply" };
    await page.waitForTimeout(500);
  }
  const stopped = await pageStop(page);
  return stopped.stop === "error" ? { kind: "state", state: "unknown" } : { kind: "stop", ...stopped };
}

// Page scripts are strings, run as written: a compiled function would carry the compiler's helpers into the page (tsx wraps
// named inner functions in __name, which the page does not have). Finds each question's controls on the screening page:
// the textareas and the buttons that lie between one question's wording and the next's, in the page's own order, and marks
// them data-hq="<index>" so Playwright can act on them.
const MARK_QUESTIONS = `((needles) => {
  const norm = (text) => Array.from(text || "").map((c) => (c.trim() === "" ? " " : c)).join("").split(" ").filter(Boolean).join(" ").toLowerCase();
  // The wording without the page's own numbering ("8. What is ...").
  const words = (text) => norm(text).replace(/^\\d+\\s*[.)]\\s*/, "");
  const everything = Array.from(document.querySelectorAll("body *"));
  // The deepest element whose text starts with the question: 29 Nov, CarDekho's labels hold the red "*" as a child, so
  // the wording is no longer a leaf.
  const starts = needles.map((needle) => {
    const want = words(needle).slice(0, 60);
    const opens = (element) => words(element.textContent).startsWith(want);
    return everything.findIndex((element) => opens(element) && !Array.from(element.children).some(opens));
  });
  everything.forEach((element) => element.removeAttribute("data-hq"));
  const shown = (element) => element.getClientRects().length > 0;
  return starts.map((start, index) => {
    if (start < 0) return { found: false, textareas: 0, buttons: [], multi: false };
    const next = starts.slice(index + 1).find((position) => position > start);
    const segment = everything.slice(start, next === undefined ? everything.length : next);
    // A text area, or a one-line box (28 Nov: CarDekho's screening asked in an input, "showed no box for a question").
    const areas = segment.filter((element) => (element.tagName === "TEXTAREA" || (element.tagName === "INPUT" && ["text", "number", "tel", "email"].includes(element.type) && !["query", "loc", "experience", "otpIdentifier"].includes(element.name))) && shown(element));
    const buttons = segment.filter((element) => element.tagName === "BUTTON" && shown(element) && !["next", "back", "previous"].includes(norm(element.textContent)));
    // Radios and checkboxes (29 Nov, CarDekho's one-page form): the option is the input's label (often the only part shown,
    // the input itself styled away), pressed as a person would.
    const pickers = segment.filter((element) => (element.tagName === "INPUT" && (element.type === "radio" || element.type === "checkbox")) || ["radio", "checkbox"].includes(element.getAttribute("role") || ""));
    const labels = [];
    pickers.forEach((input) => {
      const label = (input.labels && input.labels[0]) || input.closest("label") || input.parentElement;
      if (label && shown(label) && norm(label.textContent) && !labels.includes(label)) labels.push(label);
    });
    const multi = pickers.some((input) => input.type === "checkbox" || input.getAttribute("role") === "checkbox");
    [...areas, ...buttons, ...labels].forEach((element) => element.setAttribute("data-hq", String(index)));
    return { found: true, textareas: areas.length, buttons: [...buttons, ...labels].map((element) => (element.innerText || element.textContent || "").trim()), multi };
  });
})`;

type Layout = { found: boolean; textareas: number; buttons: string[]; multi: boolean };

async function layoutOf(page: Page, asked: Asked[]): Promise<Layout[]> {
  return (await page.evaluate(`${MARK_QUESTIONS}(${JSON.stringify(asked.map((item) => item.question))})`)) as Layout[];
}

function questionStep(page: Page, watch: HiristWatch, index: number, layout: Layout[]): SiteStep {
  const asked = watch.questions?.[index];
  const here = layout[index];
  if (!asked || !here?.found) return { kind: "unclear", detail: "Hirist's screening page did not show its questions as expected" };
  const options = here.buttons.map(clean).filter(Boolean);
  const choice = here.textareas === 0 && options.length >= 2;
  return {
    kind: "question",
    messages: index,
    question: { field: { selector: `hirist-q-${index}`, label: asked.question.slice(0, 500), type: choice ? (here.multi ? "checkbox-group" : "select") : "text", required: asked.mandatory, ...(choice ? { options } : {}) }, skip: null },
  };
}

/**
 * Hirist's "<field> required!" modal with its "Update Profile" button (28 Nov, the owner's second real Apply: "Functional area
 * required!", the press sent nothing): a profile field Hirist wants before it takes applications. Its own heading, letters
 * only, or null when no such modal is on screen.
 */
async function profileGapShown(page: Page): Promise<string | null> {
  const text = await page.locator("body").innerText({ timeout: 2000 }).catch(() => "");
  if (!/update profile/i.test(text)) return null;
  const heading = /^([A-Za-z ]{3,40}) required!?$/m.exec(text);
  return heading ? heading[1].trim() : null;
}

/** A missing-field nudge on Hirist's page: nothing was sent; the press may be tried once more after closing it. */
class ProfileNudge extends NotSentError {}

/** Closes Hirist's nudge the way a person does: Escape, then its backdrop, then a close control. Never "Update Profile". */
async function dismissNudge(page: Page) {
  await page.keyboard.press("Escape").catch(() => undefined);
  await page.waitForTimeout(700);
  if (!(await profileGapShown(page))) return;
  const backdrop = page.locator(".MuiBackdrop-root:visible").first();
  if (await backdrop.isVisible().catch(() => false)) await backdrop.click({ force: true, position: { x: 5, y: 5 } }).catch(() => undefined);
  await page.waitForTimeout(700);
  if (!(await profileGapShown(page))) return;
  const close = page.locator("[aria-label*='close' i]:visible, button:has-text('Close'):visible").first();
  if (await close.isVisible().catch(() => false)) await close.click().catch(() => undefined);
  await page.waitForTimeout(700);
}

/** Hirist's own profile-setup wizard on screen: its personal-details step has a "Save & Next" button and its own heading. */
async function profileWizardShown(page: Page): Promise<boolean> {
  const text = await page.locator("body").innerText({ timeout: 2000 }).catch(() => "");
  return /fill in your personal details/i.test(text) || (/personal details/i.test(text) && /save\s*&\s*next/i.test(text));
}

/**
 * Waits for what pressing Apply (or the screening page's last button) came to: a reply from Hirist's apply service, the
 * job page showing "Applied", the screening page's questions, a check, or the login.
 */
async function settle(page: Page, watch: HiristWatch, ms: number, questionsExpected: boolean): Promise<SiteStep> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if ((await page.locator("iframe[src*='recaptcha/api2/bframe'], iframe[src*='recaptcha/enterprise/bframe'], iframe[src*='hcaptcha']").count().catch(() => 0)) > 0) return { kind: "stopped", stop: "challenge", detail: "Hirist asked for a check" };
    if (await page.locator("input[name='otpIdentifier']").first().isVisible().catch(() => false)) return { kind: "stopped", stop: "needs_signin", detail: "Hirist asked to sign in" };
    const gap = await profileGapShown(page);
    if (gap) throw new ProfileNudge(`Hirist wants "${gap.toLowerCase()}" set in your Hirist profile before it takes applications. Nothing was sent. Update it on hirist.com, then retry. (Calls since the press: ${watch.calls.slice(-7).join("; ") || "none"})`);
    // Hirist takes no application until the profile is complete (28 Nov, the owner's first real Apply: the press opened its
    // profile wizard, "Please fill in your Personal Details", Step 1 of 5, resume to upload). Nothing was sent.
    if (await profileWizardShown(page)) throw new NotSentError("Hirist wants your Hirist profile finished first (resume and personal details) before it takes applications. Nothing was sent. Finish it on hirist.com, then retry.");
    // After a real apply Hirist moves the page to /job/applied?jobId=<id> ("Your application has been submitted successfully!").
    if (new URL(page.url()).pathname === "/job/applied") return { kind: "sent", evidence: "Hirist moved the job page to its applied page" };
    const sent = watch.replies.find((reply) => reply.ok);
    if (sent) return { kind: "sent", evidence: `Hirist's apply service answered ${sent.status} (${sent.path})` };
    const failed = watch.replies.find((reply) => !reply.ok);
    if (failed) return { kind: "unclear", detail: `Hirist's apply service answered ${failed.status} (${failed.path})` };
    // Only right after Apply: once the questions are answered and Next is pressed, the screening page is still on screen.
    if (questionsExpected && /\/screening\b/.test(new URL(page.url()).pathname) && watch.questions) {
      await page.waitForTimeout(800);
      return questionStep(page, watch, 0, await layoutOf(page, watch.questions));
    }
    if ((await visibleButtons(page).filter({ hasText: /^(Applied|Already applied)$/i }).count().catch(() => 0)) > 0) return { kind: "sent", evidence: "Hirist's job page now shows this job as applied" };
    await page.waitForTimeout(400);
  }
  return { kind: "unclear", detail: "Hirist did not answer in time" };
}

export function newWatch(page: Page): HiristWatch {
  return new HiristWatch(page);
}

/** Presses the job page's Apply. A job without questions applies at once; one with them opens its screening page. */
export async function pressApply(page: Page, watch: SiteWatch): Promise<SiteStep> {
  const hirist = watch as HiristWatch;
  const button = visibleButtons(page).filter({ hasText: /^Apply$/ }).first();
  if (!(await button.isVisible().catch(() => false))) return { kind: "unclear", detail: "Hirist's job page showed no Apply button" };
  await profileLoaded(page);
  await button.click();
  try {
    return await settle(page, hirist, WAIT_MS, true);
  } catch (error) {
    if (!(error instanceof ProfileNudge)) throw error;
    // Hirist's own Apply shows its "Functional area required!" nudge to a user whose functional area is one of two broad ones,
    // at most once a day in a browser (its page code: localStorage functionalAreaModalLastShown, 24 h), and lets the next
    // press through (29 Nov: our runs start without that memory, so every press met it; the owner's own browser applied).
    // Closed as a person closes it; its Apply buttons then stay on their spinner (29 Nov), so the page is opened again, as a
    // person reloads it, and Apply pressed once more. The page remembers the nudge for a day, so that press goes through; a
    // nudge that comes back is a real gap, not sent.
    await dismissNudge(page);
    await page.reload({ waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => undefined);
    const again = visibleButtons(page).filter({ hasText: /^Apply$/ }).first();
    await again.waitFor({ state: "visible", timeout: 20_000 }).catch(() => undefined);
    if (!(await again.isVisible().catch(() => false))) throw error;
    await profileLoaded(page);
    await again.click();
    return settle(page, hirist, WAIT_MS, true);
  }
}

/**
 * Answers the question on screen: types the text or presses the chosen option. After the last one, presses the page's own
 * "Next" (and, if Hirist then shows a review page, its own final button) and reads the outcome as pressRead does.
 */
export async function answer(page: Page, watch: SiteWatch, step: Extract<SiteStep, { kind: "question" }>, value: string | null): Promise<SiteStep> {
  const hirist = watch as HiristWatch;
  const asked = hirist.questions;
  if (!asked) throw new NotSentError("Hirist's questions were not read");
  const index = step.messages;
  const { field } = step.question;
  const pending = () => ({ key: customQuestionKey(field.label), label: field.label, type: field.type, options: field.options, required: field.required });
  if (value === null) {
    if (field.required) throw new NeedsAnswerError(pending());
  } else {
    await layoutOf(page, asked);
    const mine = page.locator(`[data-hq="${index}"]`);
    if (field.type === "select") {
      const option = (field.options ?? []).find((item) => clean(item).toLowerCase() === clean(value).toLowerCase());
      if (!option) throw new NeedsAnswerError(pending());
      await mine.filter({ hasText: exact(option) }).first().click();
    } else if (field.type === "checkbox-group") {
      const picked = optionsFor(field.options ?? [], value);
      if (!picked) throw new NeedsAnswerError(pending());
      for (const option of picked) await mine.filter({ hasText: exact(option) }).first().click();
    } else {
      const area = page.locator(`textarea[data-hq="${index}"], input[data-hq="${index}"]`).first();
      if (!(await area.isVisible().catch(() => false))) throw new NotSentError("Hirist's screening page showed no box for a question");
      // Hirist's Numeric question is a number box (its widget, 14 Dec), pay in lakhs up to 9999.99: it takes no "12 LPA",
      // and silently drops a figure over its maximum, so Next would stay disabled.
      if ((await area.getAttribute("type").catch(() => null)) === "number") {
        const figure = numberFor(field.label, value);
        if (figure === null) throw new NeedsAnswerError(pending());
        await area.fill(figure);
      } else await area.fill(value);
    }
  }
  await page.waitForTimeout(500);
  const layout = await layoutOf(page, asked);
  if (index + 1 < asked.length) return questionStep(page, hirist, index + 1, layout);

  // The last question: the page's own "Next", enabled once the mandatory ones are answered.
  const next = visibleButtons(page).filter({ hasText: /^Next$/ }).first();
  for (let tries = 0; tries < 15 && !(await next.isEnabled().catch(() => false)); tries += 1) await page.waitForTimeout(300);
  if (!(await next.isEnabled().catch(() => false))) throw new NotSentError("Hirist's Next stayed disabled after every answer; nothing was sent");
  await next.click();
  let outcome = await settle(page, hirist, 20_000, false);
  if (outcome.kind === "unclear" && /review-apply/.test(new URL(page.url()).pathname)) {
    // Hirist's review page ends with its own button.
    const final = visibleButtons(page).filter({ hasText: /^(Apply|Submit|Confirm|Send application|Send)$/i }).first();
    if (await final.isEnabled().catch(() => false)) {
      await final.click();
      outcome = await settle(page, hirist, 20_000, false);
    }
  }
  return outcome;
}

/** A saved answer as Hirist's number box takes it: pay in lakhs (its salary questions), otherwise the answer's first number. */
export function numberFor(label: string, value: string): string | null {
  if (/salary|ctc|compensation|package|lpa|lakh/i.test(label)) {
    const amount = lakhs(value);
    return amount === null ? null : String(amount);
  }
  const match = value.replace(/,/g, "").match(/\d+(?:\.\d+)?/);
  return match ? match[0] : null;
}

export const hiristApply: SiteApply = {
  maxQuestions: 20,
  readJobPage,
  newWatch: (page) => newWatch(page),
  pressApply,
  answer,
};
