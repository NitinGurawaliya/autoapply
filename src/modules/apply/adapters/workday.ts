import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Locator, Page } from "playwright";
import { runAccountStep, type AccountOutcome, type AccountPage } from "../accountStep";
import { MaybeSentError, NeedsAnswerError, RefusedError, SiteDownError, type AtsAdapter, type FilledField, type FormField, type ResolvedValue } from "../adapter";
import { degreeEntry, degreeLevel, workdayHistory, type WorkdayHistory, type WorkdayJob, type WorkdaySchool } from "./workdayHistory";

/**
 * Workday (Phase V, V4; docs/accounts/TDD.md 4.6). "Apply Manually" is a wizard behind an employer account: Create
 * Account/Sign In, My Information, My Experience, Application Questions, Voluntary Disclosures, (Self Identify), Review.
 * Every question is a `[data-automation-id^="formField-"]` block; the footer's `pageFooterNextButton` is "Save and
 * Continue" on each page and "Submit" on Review. Element ids checked live on 21-23 Nov (Cotality, wd115): the sign-up and
 * sign-in buttons sit under a `click_filter` layer that takes the click, and `beecatcher` is a decoy input for robots
 * that is never filled. Runs in the stealthy Chrome (browser.ts) with the worker's own clicks at a person's pace.
 */

const HOST = /^[a-z0-9-]+\.wd\d{1,3}\.myworkdayjobs\.com$/i;
const id = (name: string) => `[data-automation-id="${name}"]`;
const FIELD = "data-swipe-field";
const ERRORS = [id("errorMessage"), id("inputAlert"), "[role='alert']"].join(", ");
const TYPE_DELAY = 25;

/** The employer an account belongs to: the tenant, the first label of `{tenant}.wdN.myworkdayjobs.com`. */
export function workdayTenant(url: string) {
  return new URL(url).hostname.split(".")[0].toLowerCase();
}

/** The posting's "Apply Manually" page: `{posting}/apply/applyManually`, query and any apply path dropped. */
export function workdayFormUrl(applyUrl: string) {
  const url = new URL(applyUrl);
  url.search = "";
  url.hash = "";
  url.pathname = `${url.pathname.replace(/\/+$/, "").replace(/\/apply(\/.*)?$/, "")}/apply/applyManually`;
  return url.toString();
}

/** What a sign-in or sign-up said, from its own words (exported for workday-test). */
export function readAccountMessage(text: string): AccountOutcome | null {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return null;
  // Phrases only: the Create Account form's own label "Verify New Password" must not read as a verify-your-email message
  // (23 Nov dry run: it did, before any message was shown).
  if (/verify your (email|account|e-mail)|verification (email|link|code)|activate your account|account (is )?not (yet )?(verified|activated)|sent (you )?an? (email|link|verification)|check your (email|inbox)/i.test(t)) return "verify";
  if (/already (exists|in use|registered|been used)|account (with|for) this email|email address is (already|in use)/i.test(t)) return "exists";
  if (/password/i.test(t) && /(requirement|must|invalid|incorrect|wrong|not meet|doesn.t meet|does not match)/i.test(t)) return "refused";
  if (/incorrect|invalid (email|credentials|sign)|wrong|locked/i.test(t)) return "refused";
  return { error: t.slice(0, 200) };
}

const norm = (text: string) => text.replace(/\*/g, "").replace(/\s+/g, " ").trim().toLowerCase();

async function visible(page: Page, selector: string) {
  return page.locator(selector).first().isVisible().catch(() => false);
}

async function errorText(page: Page) {
  const texts = await page.locator(ERRORS).allInnerTexts().catch(() => [] as string[]);
  // Workday announces good news in the same alert role ("resume.pdf successfully uploaded", 23 Nov): not an error.
  return texts.map((text) => text.trim()).filter((text) => text && !/successfully|uploaded$/i.test(text)).join(" | ");
}

/** A name field: Workday's own keys, or a label that names a part of a person's name (not a user name or an email). */
function isNameField(value: ResolvedValue) {
  if (/^(first|last|middle|full|preferred|given|family)_?name$/i.test(value.key)) return true;
  return /\b(given|family|first|last|middle|preferred|legal|local)\b[^.?]{0,20}\bnames?\b/i.test(value.label) && !/user ?name|e-?mail/i.test(value.label);
}

/**
 * "NITIN KUMAR" → "Nitin Kumar" (23 Nov, Nitin: Workday raised "Verify that the field First Name is correctly
 * capitalized because it contains more than 2 capital letters" on every tenant, and the page read as refused). Only a
 * name written in one case is changed: "McDonald", "de Souza" and initials stay as the person wrote them.
 */
export function nameCase(text: string) {
  const letters = text.replace(/[^\p{L}]/gu, "");
  if (letters.length < 2 || (letters !== letters.toUpperCase() && letters !== letters.toLowerCase())) return text;
  return text.toLowerCase().replace(/(^|[\s'\-.])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase());
}

/**
 * Workday's warnings ("Alerts Found", "Alert-First Name ...") do not stop a page: Save and Continue pressed again goes
 * on. Its errors ("Errors Found", "Error-...", "Error: The field ... is required") do.
 */
export function onlyAlerts(text: string) {
  return /\balerts? found\b|\balert-/i.test(text) && !/\berrors? found\b|\berror-|\berror:/i.test(text);
}

async function typeInto(input: Locator, value: string) {
  await input.click();
  await input.fill("");
  await input.pressSequentially(value, { delay: TYPE_DELAY });
}

/** The button behind Workday's `click_filter` layer: the layer takes the click, as a person's click would land on it. */
async function pressGuarded(page: Page, button: string) {
  const layer = page.locator(`${id("noCaptchaWrapper")} ${id("click_filter")}`).first();
  if (await layer.isVisible().catch(() => false)) await layer.click();
  else await page.locator(id(button)).first().click();
}

// A slow tenant's first page took over 30 s after a sign-in that had worked (13 Dec Maersk, whose form was on screen in
// the failure's own screenshot; 15 Dec Ciena, still loading): both runs had given up at 30 s.
const ACCOUNT_WAIT_MS = 90_000;

/** `back`: after Create Account, the page went back to a sign-in screen (checked from the third second on). */
async function accountOutcome(page: Page, timeoutMs = ACCOUNT_WAIT_MS, backAtSignIn?: () => Promise<boolean>): Promise<AccountOutcome | "back"> {
  const started = Date.now();
  const until = started + timeoutMs;
  while (Date.now() < until) {
    await page.waitForTimeout(1000);
    if ((await visible(page, id("pageFooterNextButton"))) && !(await visible(page, id("signInContent")))) return "in";
    if (backAtSignIn && Date.now() - started > 3000 && (await backAtSignIn())) return "back";
    const said = readAccountMessage(await errorText(page));
    if (said) return said;
    // A verify-your-email message can come as a page or a dialog, not an alert.
    const box = await page.locator(`${id("signInContent")}, [role='dialog']`).first().innerText().catch(() => "");
    const verdict = readAccountMessage(box);
    if (verdict === "verify") return verdict;
  }
  return { error: `did not answer within ${Math.round(timeoutMs / 1000)} seconds` };
}

/**
 * Ticks one box of a group and says whether it holds. Clicked inside the page first, as the radios are; a box that shows
 * no tick after that (14 Dec, FIS's "Do you have a PAN number?", on both runs) gets a person's mouse click, then its
 * label, then Space. Each is read for a moment first: a late tick must not be clicked off again.
 */
async function tickBox(page: Page, box: Locator): Promise<boolean> {
  const held = async (ms: number) => {
    for (const until = Date.now() + ms; ; await page.waitForTimeout(150)) {
      if (await box.isChecked().catch(() => false)) return true;
      if (Date.now() >= until) return false;
    }
  };
  if (await held(0)) return true;
  const ways = [
    () => box.evaluate((input) => (input as HTMLInputElement).click()),
    () => box.click({ force: true, timeout: 3000 }),
    () => box.evaluate((input) => (input.id ? document.querySelector<HTMLElement>(`label[for="${CSS.escape(input.id)}"]`) : input.closest("label"))?.click()),
    () => box.press("Space", { timeout: 3000 }),
  ];
  for (const way of ways) {
    await way().catch(() => undefined);
    if (await held(1200)) return true;
  }
  return false;
}

function workdayAccountPage(page: Page): AccountPage {
  // Some tenants open on "Sign in with Google / Apple / LinkedIn, or Sign in with email" (24 Nov: Rockwell, BlackRock,
  // Signify); the email form, with its Create Account link, shows only after "Sign in with email".
  const emailForm = async () => {
    const button = page.locator(id("SignInWithEmailButton")).first();
    if (!(await button.isVisible().catch(() => false))) return;
    await button.click();
    await page.locator(`${id("signInSubmitButton")}, ${id("createAccountLink")}, ${id("createAccountSubmitButton")}`).first().waitFor({ state: "visible", timeout: 15000 }).catch(() => undefined);
  };
  const signIn = async (email: string, password: string) => {
    await emailForm();
    if (!(await visible(page, id("signInSubmitButton")))) {
      await page.locator(id("signInLink")).first().click();
      await page.locator(id("signInSubmitButton")).first().waitFor({ state: "attached", timeout: 15000 });
    }
    await typeInto(page.locator(`${id("signInContent")} ${id("email")}`).first(), email);
    await typeInto(page.locator(`${id("signInContent")} ${id("password")}`).first(), password);
    await pressGuarded(page, "signInSubmitButton");
    // Without a sign-in check, accountOutcome never answers "back".
    return (await accountOutcome(page)) as AccountOutcome;
  };
  /** The create form is gone and a sign-in screen is showing (the email form, or "Sign in with email"). */
  const backAtSignIn = async () =>
    !(await visible(page, id("createAccountSubmitButton"))) && ((await visible(page, id("SignInWithEmailButton"))) || (await visible(page, id("signInSubmitButton"))));
  return {
    signedIn: async () => (await visible(page, id("pageFooterNextButton"))) && !(await visible(page, id("signInContent"))),
    signIn,
    create: async (email, password, consent) => {
      await emailForm();
      if (!(await visible(page, id("createAccountSubmitButton")))) {
        await page.locator(id("createAccountLink")).first().click();
        await page.locator(id("createAccountSubmitButton")).first().waitFor({ state: "attached", timeout: 15000 });
      }
      await typeInto(page.locator(`${id("signInContent")} ${id("email")}`).first(), email);
      await typeInto(page.locator(`${id("signInContent")} ${id("password")}`).first(), password);
      await typeInto(page.locator(`${id("signInContent")} ${id("verifyPassword")}`).first(), password);
      const box = page.locator(id("createAccountCheckbox")).first();
      if (consent && (await box.count()) > 0 && !(await box.isChecked().catch(() => false))) await box.check({ force: true });
      await pressGuarded(page, "createAccountSubmitButton");
      // Some tenants make the account and go back to their sign-in screen instead of opening the form (24 Nov: Zebra,
      // Signify, BlackRock; read as "did not answer"): then the agent signs in with what it just made, and that answer
      // (in, verify your email, refused) is the outcome.
      const outcome = await accountOutcome(page, ACCOUNT_WAIT_MS, backAtSignIn);
      return outcome === "back" ? signIn(email, password) : outcome;
    },
  };
}

/** An upload that asks for an identity document, which the agent never sends. */
const IDENTITY_UPLOAD = /national id|passport|aadha?ar|\bpan card\b|identity (document|card|proof)|proof of identity|government[- ]issued|driver'?s licen[cs]e|social security/i;

/** Reads the visible page's questions; each block gets a `data-swipe-field` index for its selector. */
async function readPage(page: Page): Promise<FormField[]> {
  // The footer shows before the page's questions are drawn (23 Nov dry run: My Information read as 0 fields).
  await page.locator('[data-automation-id^="formField-"], input[data-automation-id="file-upload-input-ref"]').first().waitFor({ state: "visible", timeout: 20000 }).catch(() => undefined);
  const step = await activeStep(page);
  // Workday draws a page in stages (23 Nov: the radio group came after the first read): read once the number of
  // question blocks has held for a moment.
  let last = -1;
  for (let tries = 0; tries < 15; tries += 1) {
    await page.waitForTimeout(700);
    const count = await page.locator('[data-automation-id^="formField-"]').count();
    if (count === last && count > 0) break;
    last = count;
  }
  // Work Experience and Education with profile entries to add are the adapter's own (fillHistory): held back until it
  // has filled them, after the resume upload; then only a required box it left empty goes to the resolver.
  const history = HISTORY.get(page);
  const hold = { work: (history?.jobs.length ?? 0) > 0, education: (history?.schools.length ?? 0) > 0, before: HISTORY_DONE.get(page) !== step };
  const raw = await page.evaluate(({ attr, hold }) => {
    // Each page has its own container (applyFlowMyInfoPage, ...): the whole body is read, the footer has no fields.
    const root = document.querySelector('[data-automation-id^="applyFlow"][data-automation-id$="Page"]') ?? document.body;
    const held = [...root.querySelectorAll("h2, h3, h4")]
      .filter((head) => {
        const title = (head.textContent ?? "").replace(/\s+/g, " ").trim();
        return (hold.work && /^(work experience|employment( history)?|work history)$/i.test(title)) || (hold.education && /^education$/i.test(title));
      })
      .map((head) => head.closest('[role="group"]') ?? head.parentElement)
      .filter((section): section is HTMLElement => Boolean(section));
    const blocks = [...root.querySelectorAll<HTMLElement>('[data-automation-id^="formField-"]')].filter((el) => !el.parentElement?.closest('[data-automation-id^="formField-"]') && el.getClientRects().length > 0); // offsetParent is null for a display:contents fieldset (23 Nov: the radio group was dropped)
    // No named helpers in here: the bundler wraps them in __name, which the page does not have (23 Nov).
    const out: Array<{ index: number; label: string; type: string; required: boolean; options: string[]; auto: string; context: string }> = [];
    blocks.forEach((el, index) => {
      el.setAttribute(attr, String(index));
      const labelEl = el.querySelector("legend") ?? el.querySelector("label");
      const label = (labelEl?.textContent ?? el.getAttribute("aria-label") ?? "").replace(/\s+/g, " ").trim();
      const required = /\*/.test(label) || Boolean(el.querySelector('[aria-required="true"], [required]')) || /required/i.test(el.querySelector("button[aria-label]")?.getAttribute("aria-label") ?? "");
      const auto = el.getAttribute("data-automation-id") ?? "";
      if (held.some((section) => section.contains(el)) && (hold.before || !required)) return;
      const listbox = el.querySelector<HTMLElement>('button[aria-haspopup="listbox"]');
      const text = el.querySelector<HTMLInputElement>('input[type="text"], input:not([type]), input[type="email"], input[type="tel"]');
      let type = "text";
      let options: string[] = [];
      let answered = false;
      if (el.querySelector('input[type="file"]')) type = "file";
      else if (listbox) {
        type = "select";
        answered = !/select one/i.test(listbox.innerText) && listbox.innerText.trim() !== "";
      } else if (el.querySelector('[data-uxi-widget-type="selectinput"], [data-automation-id="multiselectInputContainer"], [data-automation-id="searchBox"]')) {
        type = "search";
        answered = Boolean(el.querySelector('[data-automation-id="selectedItem"]'));
      } else if (el.querySelector('input[type="radio"]')) {
        type = "radio";
        options = [...el.querySelectorAll('input[type="radio"]')].map((input) => ((input.id ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`)?.textContent : null) ?? input.closest("div")?.querySelector("label")?.textContent ?? input.getAttribute("aria-label") ?? "").trim()).filter(Boolean);
        answered = Boolean(el.querySelector('input[type="radio"]:checked'));
      } else if (el.querySelectorAll('input[type="checkbox"]').length > 1) {
        type = "checkbox-group";
        options = [...el.querySelectorAll('input[type="checkbox"]')].map((input) => ((input.id ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`)?.textContent : null) ?? input.closest("div")?.querySelector("label")?.textContent ?? input.getAttribute("aria-label") ?? "").trim()).filter(Boolean);
      } else if (el.querySelector('input[type="checkbox"]')) type = "checkbox";
      else if (el.querySelector('[data-automation-id^="dateSection"]')) {
        type = "date";
        const parts = [...el.querySelectorAll<HTMLInputElement>('input[data-automation-id^="dateSection"]')];
        answered = parts.length > 0 && parts.every((input) => input.value.trim() !== "" || Boolean(input.getAttribute("aria-valuenow")));
      }
      else if (el.querySelector("textarea")) {
        type = "textarea";
        answered = (el.querySelector("textarea")?.value ?? "").trim() !== "";
      } else if (!text) return;
      // An address Workday filled from the resume with a dash look-alike is not taken as answered (24 Nov, Nitin: the
      // parsed LinkedIn box held "…/in/name–x/" and Workday then refused it as an invalid URL): it is filled again.
      else answered = text.value.trim() !== "" && !(/[‐-―−]/.test(text.value) && /:\/\/|www\.|linkedin/i.test(text.value));
      // Workday fills some itself (Country, the account's email, a returning candidate's details): left as they are.
      if (answered) return;
      // A phone extension is never ours to fill (23 Nov: "Phone Extension" took the phone number by its label).
      if (/extension$/i.test(auto)) return;
      // An upload box's own label is only "Upload a file (5MB max)": the section heading above it says what it is for
      // (24 Nov, Newfold: "Resume/CV" and "Additional Attachments: Please provide all National ID's ...").
      let context = "";
      if (type === "file") {
        const heads = [...root.querySelectorAll<HTMLElement>("h2, h3, h4")].filter((head) => head.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
        const head = heads[heads.length - 1];
        context = head ? `${head.textContent ?? ""} ${(head.parentElement?.innerText ?? "").slice(0, 250)}`.replace(/\s+/g, " ").trim() : "";
      }
      out.push({ index, label, type, required, options, auto, context });
    });
    // The resume input on My Experience is not always inside a formField block.
    const file = document.querySelector<HTMLInputElement>('input[data-automation-id="file-upload-input-ref"]');
    if (file && !out.some((field) => field.type === "file")) {
      const holder = (file.closest("section, div") ?? file) as HTMLElement;
      holder.setAttribute(attr, "file");
      out.push({ index: -1, label: "Resume/CV", type: "file", required: false, options: [], auto: "file-upload-input-ref", context: "Resume/CV" });
    }
    return out;
  }, { attr: FIELD, hold });

  const fields: FormField[] = [];
  for (const field of raw) {
    const selector = field.index < 0 ? `[${FIELD}="file"]` : `[${FIELD}="${field.index}"]`;
    let options = field.options.length > 0 ? field.options : undefined;
    if (field.type === "select") options = await listboxOptions(page, selector).catch(() => undefined);
    let hintKey = hintFor(field.auto, field.type);
    if (field.type === "file") {
      const about = `${field.label} ${field.context}`;
      // Identity documents are never sent (CLAUDE.md hard rules): a required one stops the run with the reason, an
      // optional one is left empty, and the resume never goes into such a box.
      if (IDENTITY_UPLOAD.test(about)) {
        if (field.required) throw new Error(`Workday's form asks for an identity document as a required upload ("${field.context.slice(0, 90)}"); your agent never sends identity documents. Nothing was sent.`);
        continue;
      }
      // Only a box about a resume takes the resume; any other upload is left to the resolver (a cover letter, say).
      hintKey = /resume|\bcv\b|curriculum/i.test(about) || field.auto === "file-upload-input-ref" ? "resume" : undefined;
    }
    fields.push({ selector, label: field.label.replace(/\*/g, "").trim(), type: field.type === "search" ? "text" : field.type, required: field.required, options, hintKey });
  }
  const seen = SEEN.get(page);
  if (!seen || seen.step !== step) SEEN.set(page, { step, labels: new Set(fields.map((field) => field.label)), retried: new Set() });
  else for (const field of fields) seen.labels.add(field.label);
  return fields;
}

/**
 * The questions already handed to the runner on the page now showing. A question that appears only once another is
 * answered (23 Nov, Cisco: "office # times per week") is found by reading the page again before Save and Continue;
 * a required one we filled that still reads empty is handed back once more.
 */
const SEEN = new WeakMap<Page, { step: string; labels: Set<string>; retried: Set<string> }>();

async function leftOnPage(page: Page): Promise<FormField[]> {
  const before = SEEN.get(page);
  const step = await activeStep(page);
  if (!before || before.step !== step) return [];
  const known = new Set(before.labels);
  const retried = before.retried;
  const fields = await readPage(page);
  return fields.filter((field) => {
    if (!known.has(field.label)) return true;
    if (!field.required || retried.has(field.label)) return false;
    retried.add(field.label);
    return true;
  });
}

/**
 * Work history (4 Dec: 10 of 12 Workday applications carried no job, most no school). My Experience shows Work
 * Experience and Education as sections under their own headings (`h4`, inside a `role="group"`), each entry a panel
 * of its own; many tenants show a section closed behind "Add" (Cisco), some with one empty entry drawn (Fractal's
 * Education). The resolver maps by label and repeated entries share theirs (Job Title, From, To), so the adapter adds
 * and fills one entry per profile job and school itself, after the resume upload: a section Workday filled from the
 * resume is left as it is.
 */
const HISTORY = new WeakMap<Page, WorkdayHistory>();
/** The step whose work history was filled (readPage holds those sections back until then). */
const HISTORY_DONE = new WeakMap<Page, string>();
/** Entries filled while moving between pages (a page with no other question), reported with the next fill. */
const HISTORY_LATER = new WeakMap<Page, FilledField[]>();

type HistoryKind = "work" | "education";
const SECTION: Record<HistoryKind, { name: string; key: string }> = { work: { name: "Work Experience", key: "work_experience" }, education: { name: "Education", key: "education" } };

/** Tags the section (`data-swipe-section`) and its entries (`data-swipe-panel="work-0"`); for each entry, whether it holds one. Null: no section. */
async function historyPanels(page: Page, kind: HistoryKind): Promise<boolean[] | null> {
  return page.evaluate((kind) => {
    const heading = [...document.querySelectorAll("h2, h3, h4")].find((head) => {
      const title = (head.textContent ?? "").replace(/\s+/g, " ").trim();
      return kind === "work" ? /^(work experience|employment( history)?|work history)$/i.test(title) : /^education$/i.test(title);
    });
    const section = heading ? (heading.closest('[role="group"]') ?? heading.parentElement) : null;
    if (!section) return null;
    section.setAttribute("data-swipe-section", kind);
    // An entry is a group of question blocks (`Work-Experience-1-panel`); a date's own group sits inside a block.
    const panels = [...section.querySelectorAll<HTMLElement>('[role="group"]')].filter((group) => group !== section && !group.closest('[data-automation-id^="formField-"]') && group.querySelector('[data-automation-id^="formField-"]'));
    return panels.map((panel, at) => {
      panel.setAttribute("data-swipe-panel", `${kind}-${at}`);
      const key = [...panel.querySelectorAll('[data-automation-id^="formField-"]')].find((block) => /jobTitle|school/i.test(block.getAttribute("data-automation-id") ?? "") || /job title|school|university/i.test(block.querySelector("label, legend")?.textContent ?? ""));
      const input = key?.querySelector<HTMLInputElement>('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])');
      return Boolean(key && ((input && input.value.trim() !== "") || key.querySelector('[data-automation-id="selectedItem"]')));
    });
  }, kind);
}

/** Presses the section's Add (or Add Another) and waits for the new entry. */
async function addPanel(page: Page, kind: HistoryKind, count: number) {
  const section = page.locator(`[data-swipe-section="${kind}"]`).first();
  let add = section.locator(id("add-button")).last();
  if ((await add.count()) === 0) add = section.getByRole("button", { name: /^add( another)?$/i }).last();
  if ((await add.count()) === 0) return false;
  await add.scrollIntoViewIfNeeded().catch(() => undefined);
  await add.click();
  for (let look = 0; look < 12; look += 1) {
    await page.waitForTimeout(500);
    if (((await historyPanels(page, kind)) ?? []).length > count) return true;
  }
  return false;
}

/** An entry's boxes by what they ask, by Workday's own ids or their labels; each tagged `data-swipe-history`. */
async function panelFields(page: Page, kind: HistoryKind, at: number) {
  return page.evaluate(
    ({ kind, panel }) => {
      const out: Array<{ role: string; label: string; type: string; required: boolean; selector: string }> = [];
      document.querySelector(panel)?.querySelectorAll<HTMLElement>('[data-automation-id^="formField-"]').forEach((block) => {
        if (block.parentElement?.closest('[data-automation-id^="formField-"]')) return;
        const auto = block.getAttribute("data-automation-id") ?? "";
        const label = (block.querySelector("legend, label")?.textContent ?? "").replace(/\s+/g, " ").trim();
        const both = `${auto} ${label}`;
        let role = "";
        if (kind === "work") {
          if (/jobTitle|job title|position|designation/i.test(both)) role = "title";
          else if (/company|employer|organi[sz]ation/i.test(both)) role = "company";
          else if (/location/i.test(both)) role = "location";
          else if (/currentlyWork|currently work/i.test(both)) role = "current";
          else if (/startDate/i.test(auto) || /^from\b/i.test(label)) role = "from";
          else if (/endDate/i.test(auto) || /^to\b/i.test(label)) role = "to";
          else if (/description/i.test(both)) role = "description";
        } else if (/fieldOfStudy|field of study|major|discipline|speciali[sz]ation/i.test(both)) role = "field";
        else if (/degree/i.test(both)) role = "degree";
        else if (/school|university|institut|college/i.test(both)) role = "school";
        else if (/firstYear|startDate/i.test(auto) || /^from\b/i.test(label)) role = "from";
        else if (/lastYear|endDate/i.test(auto) || /^to\b/i.test(label)) role = "to";
        if (!role) return;
        let type = "text";
        if (block.querySelector('button[aria-haspopup="listbox"]')) type = "select";
        else if (block.querySelector('[data-automation-id^="dateSection"]')) type = "date";
        else if (block.querySelector("textarea")) type = "textarea";
        else if (block.querySelector('input[type="checkbox"]')) type = "checkbox";
        const tag = `${document.querySelector(panel)?.getAttribute("data-swipe-panel")}-${role}`;
        block.setAttribute("data-swipe-history", tag);
        const required = /\*/.test(label) || Boolean(block.querySelector('[aria-required="true"], [required]'));
        out.push({ role, label: label.replace(/\*/g, "").trim(), type, required, selector: `[data-swipe-history="${tag}"]` });
      });
      return out;
    },
    { kind, panel: `[data-swipe-panel="${kind}-${at}"]` },
  );
}

/** A Degree list's entry for the degree as written: the degree itself ("B.Tech"), else its level ("Bachelor's Degree"). */
function degreeOption(options: string[], degree: string) {
  const level = degreeLevel(degree);
  return bestOption(options, degree) ?? degreeEntry(options, degree) ?? (level ?(bestOption(options, level) ?? options.find((option) => norm(option).startsWith(norm(level))) ?? closestByWords(options, level)) : undefined);
}

async function fillPanel(page: Page, kind: HistoryKind, at: number, item: WorkdayJob | WorkdaySchool): Promise<FilledField[]> {
  const fields = await panelFields(page, kind, at);
  const job = kind === "work" ? (item as WorkdayJob) : null;
  const school = kind === "education" ? (item as WorkdaySchool) : null;
  const wanted: Array<[string, string]> = job
    ? [["title", job.title], ["company", job.company], ["location", job.location], ["current", job.current ? "Yes" : ""], ["from", job.from], ["to", job.current ? "" : job.to], ["description", job.description]]
    : [["school", school!.school], ["degree", school!.degree], ["field", school!.field], ["from", school!.from], ["to", school!.to]];
  const entry = `${SECTION[kind].name} ${at + 1}`;
  const done: FilledField[] = [];
  for (const [role, text] of wanted) {
    const field = fields.find((candidate) => candidate.role === role);
    if (!field || !text) continue;
    let answer = text;
    if (role === "degree" && field.type === "select") {
      const pick = degreeOption(await listboxOptions(page, field.selector).catch(() => [] as string[]), text);
      if (!pick) {
        console.log(`workday: ${entry}: no Degree entry fits; left to the form's questions`);
        continue;
      }
      answer = pick;
    }
    const value: ResolvedValue = { key: `${SECTION[kind].key}_${at + 1}_${role}`, label: `${field.label} (${entry})`, value: answer, source: "resume", selector: field.selector, type: field.type, required: field.required };
    try {
      await fillOne(page, value);
      done.push({ key: value.key, label: value.label, value: value.value, source: value.source, selector: value.selector });
    } catch (error) {
      // Left empty: a required box comes back to the resolver when the page is read again (leftOnPage). Never the value.
      console.log(`workday: ${entry}: "${field.label.slice(0, 40)}" not filled (${error instanceof NeedsAnswerError ? "no matching entry" : "the page did not take it"})`);
      await page.keyboard.press("Escape").catch(() => undefined);
    }
  }
  return done;
}

/** One entry per profile job and school, newest first (workdayHistory caps them), once per page. */
async function fillHistory(page: Page): Promise<FilledField[]> {
  const history = HISTORY.get(page);
  // Before the step is read: on a page without Workday's progress bar the read waits 30 s.
  if (!history) return [];
  const step = await activeStep(page);
  if (HISTORY_DONE.get(page) === step) return [];
  HISTORY_DONE.set(page, step);
  const filled: FilledField[] = [];
  for (const kind of ["work", "education"] as const) {
    const items: Array<WorkdayJob | WorkdaySchool> = kind === "work" ? history.jobs : history.schools;
    if (items.length === 0) continue;
    // Workday may still be drawing what it read from the resume just uploaded.
    if (filled.length === 0) await page.waitForTimeout(1500);
    const panels = await historyPanels(page, kind);
    if (!panels) continue;
    if (panels.some(Boolean)) {
      console.log(`workday: ${SECTION[kind].name} already holds ${panels.filter(Boolean).length} entries (from the resume); left as it is`);
      continue;
    }
    let count = panels.length;
    for (let at = 0; at < items.length; at += 1) {
      if (at >= count) {
        if (!(await addPanel(page, kind, count))) {
          console.log(`workday: ${SECTION[kind].name}: could not add entry ${at + 1}`);
          break;
        }
        count += 1;
      }
      filled.push(...(await fillPanel(page, kind, at, items[at])));
    }
    console.log(`workday: ${SECTION[kind].name}: ${Math.min(items.length, count)} entries`);
  }
  return filled;
}

/** Standard keys from Workday's own field ids, so name, contact and resume map without the model. */
function hintFor(auto: string, type: string): string | undefined {
  if (type === "file") return "resume";
  // Two spellings seen: `legalNameSection_firstName` (older tenants) and `legalName--firstName` (Cotality, 23 Nov).
  const rules: Array<[RegExp, string]> = [
    [/legalName(Section)?[-_]+firstName$/i, "first_name"],
    [/legalName(Section)?[-_]+lastName$/i, "last_name"],
    [/formField-email$/i, "email"],
    [/formField-phone-?number$/i, "phone"],
    [/formField-(addressSection_)?city$/i, "city"],
    [/countryDropdown|formField-country$/i, "country"],
    [/linkedin/i, "linkedin"],
  ];
  return rules.find(([pattern]) => pattern.test(auto))?.[1];
}

/**
 * The options of the dropdown a button just opened: the list its `aria-controls` names, else a visible popup list.
 * Not a prompt's own list of chosen items (`selectedItemList`): 23 Nov, the State dropdown read "India (+91)", the
 * phone code chosen in another box, as its first option.
 */
async function openedOptions(page: Page, button: Locator) {
  const controls = await button.getAttribute("aria-controls").catch(() => null);
  if (controls) {
    const owned = page.locator(`[id="${controls}"] [role="option"]`);
    if (await owned.first().isVisible({ timeout: 3000 }).catch(() => false)) return owned;
  }
  // Only a list that was not already showing before the click (markShownLists): 24 Nov, ZEISS's Primary Nationality
  // read the Citizenship box's list, still on screen, and was offered "Citizen (India)".
  return page.locator('[role="listbox"]:visible:not([data-automation-id="selectedItemList"]):not([data-swipe-stale]) [role="option"]:not([data-automation-id="selectedItem"])');
}

/**
 * Marks the lists that belong to other questions before a dropdown opens (a search box's list of chosen items lives
 * inside its own question block), so openedOptions never reads them. The dropdown's own block and Workday's popup list,
 * which it reuses for every dropdown, stay readable.
 */
async function markShownLists(page: Page, ownSelector: string) {
  await page.evaluate((own) => {
    document.querySelectorAll("[data-swipe-stale]").forEach((node) => node.removeAttribute("data-swipe-stale"));
    document.querySelectorAll<HTMLElement>('[role="listbox"]').forEach((node) => {
      const block = node.closest('[data-automation-id^="formField-"]');
      if (block && !block.matches(own)) node.setAttribute("data-swipe-stale", "1");
    });
  }, ownSelector).catch(() => undefined);
}

async function listboxOptions(page: Page, selector: string): Promise<string[]> {
  const button = page.locator(`${selector} button[aria-haspopup="listbox"]`).first();
  await markShownLists(page, selector);
  await button.click();
  const list = await openedOptions(page, button);
  await list.first().waitFor({ state: "visible", timeout: 5000 });
  const options = (await list.allInnerTexts()).map((text) => text.trim()).filter((text) => text && !/^select one$/i.test(text));
  await page.keyboard.press("Escape");
  return [...new Set(options)];
}

export function bestOption(options: string[], value: string) {
  const want = norm(value);
  // Past an exact match, only whole words count, and an option that negates ("Non-citizen (India)", "Not a veteran") is
  // never taken for an answer that does not (24 Nov, ZEISS: "India" took "Non-citizen (British Indian Ocean
  // Territory)" because "british indian" contains the letters "india").
  const fair = options.filter((option) => negates(value) || !negates(option));
  return (
    options.find((option) => norm(option) === want) ??
    fair.find((option) => norm(option).startsWith(want) && !/[a-z0-9]/.test(norm(option).charAt(want.length))) ??
    fair.find((option) => hasWords(option, value) || hasWords(value, option))
  );
}

const wordsOf = (text: string) => norm(text).split(/[^a-z0-9]+/).filter(Boolean);
/** `haystack` holds `needle`'s words in order, as whole words ("Citizen (India)" holds "India"; "Indian" does not). */
const hasWords = (haystack: string, needle: string) => {
  const want = wordsOf(needle).join(" ");
  return want !== "" && ` ${wordsOf(haystack).join(" ")} `.includes(` ${want} `);
};
/** "Non-citizen", "Not a protected veteran": a negating option. */
const negates = (text: string) => wordsOf(text).some((word) => word === "non" || word === "not");

/**
 * Clicks the entry whose own text is exactly `text` (the last one when the page repeats it). Never a substring:
 * Playwright's hasText matches inside words, and "Male" clicked "Female" (24 Nov, ZEISS's Gender showed "Female" for
 * an answer of "Male"). False when no entry has that text.
 */
async function clickExact(items: Locator, text: string, options: { force?: boolean; last?: boolean } = {}) {
  const texts = (await items.allInnerTexts()).map((entry) => norm(entry));
  const want = norm(text);
  const at = options.last ? texts.lastIndexOf(want) : texts.indexOf(want);
  if (at < 0) return false;
  await items.nth(at).click(options.force ? { force: true } : undefined);
  return true;
}

async function fillOne(page: Page, value: ResolvedValue) {
  const block = page.locator(value.selector).first();
  switch (value.type) {
    case "select": {
      // The last dropdown's list must be gone before this one opens (23 Nov: a Yes/No question read the salary list
      // still on screen and found no "Yes").
      await page.locator('[role="listbox"]:visible:not([data-automation-id="selectedItemList"])').first().waitFor({ state: "hidden", timeout: 3000 }).catch(() => undefined);
      // A search box's popup still open is closed first: its entries would be read as this dropdown's (24 Nov, ZEISS:
      // "Primary Nationality" was offered the Citizenship list's "Citizen (India)").
      if (await page.locator('[data-automation-id="promptOption"]').first().isVisible().catch(() => false)) {
        await page.keyboard.press("Escape").catch(() => undefined);
        await page.locator('[data-automation-id="promptOption"]').first().waitFor({ state: "hidden", timeout: 3000 }).catch(() => undefined);
      }
      const opener = block.locator('button[aria-haspopup="listbox"]').first();
      await opener.scrollIntoViewIfNeeded().catch(() => undefined);
      // A search box's popup left open can sit over the next dropdown (24 Nov, ZEISS: "Primary Nationality" under the
      // Citizenship list never took a click in 30 s): close it and press the button itself.
      await markShownLists(page, value.selector);
      // Workday reuses one popup for its lists and fills it after the click: what it showed before is read as stale
      // (24 Nov, ZEISS: Primary Nationality read the Citizenship popup's "Citizen (India)" before its own countries).
      const shownBefore = (await page.locator('[role="listbox"]:visible [role="option"]').allInnerTexts().catch(() => [] as string[])).join("|");
      await opener.click({ timeout: 8000 }).catch(async () => {
        await page.keyboard.press("Escape").catch(() => undefined);
        await page.waitForTimeout(400);
        await opener.click({ force: true, timeout: 8000 });
      });
      let list = await openedOptions(page, opener);
      // A list that did not open is pressed for once more (7 Dec, Morningstar: "gender identity" showed no options in 5 s).
      await list.first().waitFor({ state: "visible", timeout: 5000 }).catch(async () => {
        await page.keyboard.press("Escape").catch(() => undefined);
        await page.waitForTimeout(500);
        await markShownLists(page, value.selector);
        await opener.click({ force: true, timeout: 8000 });
        list = await openedOptions(page, opener);
        await list.first().waitFor({ state: "visible", timeout: 5000 });
      });
      // The list is read once it has changed from before the click and held for one more look (up to 5 s).
      let options: string[] = [];
      for (let look = 0, previous = ""; look < 10; look += 1) {
        options = (await list.allInnerTexts()).map((text) => text.trim()).filter(Boolean);
        const now = options.join("|");
        if (now !== "" && (now !== shownBefore || shownBefore === "") && now === previous) break;
        previous = now;
        await page.waitForTimeout(500);
      }
      const pick = bestOption(options, value.value) ?? declineOption(options, value.value);
      if (!pick) {
        await page.keyboard.press("Escape");
        throw new NeedsAnswerError({ key: value.key, label: value.label, type: "select", options: options.filter((option) => !/^select one$/i.test(option)), required: value.required ?? true });
      }
      await clickExact(list, pick);
      await list.first().waitFor({ state: "hidden", timeout: 3000 }).catch(() => undefined);
      // The box must show the choice (23 Nov, Cisco: "Internship/Co-Op? = No" did not stick): once more, then a box that
      // still shows something else stops the run rather than send a wrong answer.
      if (norm(await opener.innerText().catch(() => "")) !== norm(pick)) {
        await markShownLists(page, value.selector);
        await opener.click({ force: true });
        const again = await openedOptions(page, opener);
        await clickExact(again, pick, { force: true }).catch(() => false);
        await page.waitForTimeout(600);
        if (norm(await opener.innerText().catch(() => "")) !== norm(pick)) throw new Error(`Workday did not take "${pick}" for "${value.label.slice(0, 60)}"`);
      }
      return;
    }
    case "radio": {
      // Only the radio buttons' own labels: the question is a label too, and "No" once matched "DXC TechNOlogy" in it
      // (23 Nov). The input is clicked natively, inside the page: Workday's label never settles for a click, and
      // Playwright's check did not register.
      const radios = block.locator('input[type="radio"]');
      const choices = await radios.evaluateAll((inputs) => inputs.map((input) => ((input.id ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`)?.textContent : null) ?? input.getAttribute("aria-label") ?? "").trim()));
      const want = norm(value.value);
      const at = choices.findIndex((text) => norm(text) === want) >= 0 ? choices.findIndex((text) => norm(text) === want) : choices.findIndex((text) => norm(text).startsWith(want) || want.startsWith(norm(text)));
      if (at < 0) throw new NeedsAnswerError({ key: value.key, label: value.label, type: "radio", options: choices.filter(Boolean), required: value.required ?? true });
      await radios.nth(at).evaluate((input) => (input as HTMLInputElement).click());
      if (!(await radios.nth(at).isChecked().catch(() => false))) throw new Error(`Workday did not take "${choices[at]}" for "${value.label.slice(0, 60)}"`);
      return;
    }
    case "checkbox": {
      const box = block.locator('input[type="checkbox"]').first();
      if (!/^(y|yes|true|checked|1)$/i.test(value.value.trim()) || (await box.isChecked())) return;
      // Workday's styled box can swallow Playwright's click (24 Nov, Fractal: "Clicking the checkbox did not change its
      // state"): then the input is clicked natively inside the page, as the radios are, and must read checked after.
      await box.check({ force: true }).catch(async () => {
        await box.evaluate((input) => (input as HTMLInputElement).click());
        await page.waitForTimeout(400);
      });
      if (!(await box.isChecked().catch(() => false))) throw new Error(`Workday did not take the tick for "${value.label.slice(0, 60)}"`);
      return;
    }
    case "checkbox-group": {
      // Each box by its own label, clicked natively inside the page and read back (7 Dec, Genpact: "Please share your
      // shift preference" had its label clicked, no box was ticked, and Workday refused the page as empty).
      const boxes = block.locator('input[type="checkbox"]');
      const labels = await boxes.evaluateAll((inputs) => inputs.map((input) => ((input.id ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`)?.textContent : null) ?? input.closest("div")?.querySelector("label")?.textContent ?? input.getAttribute("aria-label") ?? "").trim()));
      let wanted = value.value.split(/\n/).map((line) => line.trim()).filter(Boolean);
      // "Day Job, Flex Job": two choices when every part is one of the boxes.
      const parts = wanted.length === 1 ? wanted[0].split(/[,;]/).map((part) => part.trim()).filter(Boolean) : [];
      if (parts.length > 1 && parts.every((part) => bestOption(labels, part))) wanted = parts;
      let matched = 0;
      let ticked = 0;
      for (const choice of wanted) {
        const at = labels.indexOf(bestOption(labels, choice) ?? "");
        if (at < 0) continue;
        matched += 1;
        if (await tickBox(page, boxes.nth(at))) ticked += 1;
      }
      if (matched === 0) throw new NeedsAnswerError({ key: value.key, label: value.label, type: "checkbox-group", options: labels.filter(Boolean), required: value.required ?? true });
      if (ticked === 0) throw new Error(`Workday did not take the ticks for "${value.label.slice(0, 60)}"`);
      return;
    }
    case "date": {
      const parsed = workdayDate(value.value);
      if (!parsed) throw new NeedsAnswerError({ key: value.key, label: `${value.label} (a date)`, type: "text", required: value.required ?? true });
      const { year, month, day } = parsed;
      const part = async (name: string, text: string | undefined) => {
        const input = block.locator(`[data-automation-id="${name}"]`).first();
        // A display layer sits over each date part (23 Nov: a click timed out): focus the input and type, as a keyboard does.
        if (text && (await input.count()) > 0) {
          await input.focus();
          await page.keyboard.type(text, { delay: TYPE_DELAY });
        }
      };
      await part("dateSectionMonth-input", month);
      await part("dateSectionDay-input", day);
      await part("dateSectionYear-input", year);
      return;
    }
    case "textarea":
      await typeInto(block.locator("textarea").first(), value.value);
      return;
    default: {
      // A search box ("How did you hear about us?", skills): type, Enter, then the matching suggestion.
      const search = block.locator('[data-uxi-widget-type="selectinput"], [data-automation-id="searchBox"] input, [data-automation-id="multiselectInputContainer"] input').first();
      if ((await search.count()) > 0) {
        await fillPrompt(page, block, search, value);
        return;
      }
      const input = block.locator('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([data-automation-id="beecatcher"])').first();
      // Workday asks the country code in its own box (Country Phone Code): the number goes in without it.
      // Workday checks a LinkedIn address as https://www.linkedin.com/... (23 Nov: "Invalid LinkedIn URL" without www).
      // An address never holds a dash look-alike: 24 Nov, Nitin's LinkedIn slug had an en dash from his resume's PDF
      // ("…/in/name–x/") and Workday answered "Invalid LinkedIn URL"; the hyphen is what the address has.
      const url = (text: string) => text.trim().replace(/[‐-―−]/g, "-");
      const text =
        value.key === "phone"
          ? value.value.replace(/^\s*\+\d{1,3}[\s-]*/, "").replace(/[\s-]/g, "")
          : /linkedin\.com/i.test(value.value)
            ? url(value.value).replace(/^(https?:\/\/)?(www\.)?linkedin\.com/i, "https://www.linkedin.com")
            : /^\s*https?:\/\//i.test(value.value)
              ? url(value.value)
              : isNameField(value)
              ? nameCase(value.value)
              : value.value;
      await typeInto(input, text);
      await input.press("Tab");
    }
  }
}

/** The open popup's entries: never another box's chosen item, which Workday also marks as an option ("India (+91)"). */
async function promptEntries(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-automation-id="promptOption"]')]
      .filter((el) => (el as HTMLElement).getClientRects().length > 0 && !el.closest('[data-automation-id="selectedItem"], [data-automation-id="selectedItemList"]'))
      .map((el) => (el.textContent ?? "").trim())
      .filter(Boolean),
  );
}

/** Words shared with the answer, for a list whose wording differs ("Computer Science" for "Computer Science and Engineering"). */
function closestByWords(options: string[], value: string) {
  const want = new Set(norm(value).split(/[^a-z0-9]+/).filter((word) => word.length > 2 && !/^(and|the|for|with)$/.test(word)));
  let best: string | undefined;
  let score = 0;
  // A negating option ("Non-citizen (…)") never wins on shared words for an answer that does not negate.
  for (const option of options.filter((entry) => negates(value) || !negates(entry))) {
    const shared = norm(option).split(/[^a-z0-9]+/).filter((word) => want.has(word)).length;
    if (shared > score) [best, score] = [option, shared];
  }
  return best;
}

const DECLINE = /\bdecline|(\bnot|n.t) (wish|want) to|prefer not|rather not|choose not/i;

/** A decline answer in the list's own words ("Decline to answer" → "I don't wish to answer"); never for any other answer. */
export function declineOption(options: string[], value: string) {
  return DECLINE.test(value) ? options.find((option) => DECLINE.test(option)) : undefined;
}

/**
 * A prompt box already holding the answer (7 Dec, Genpact: "Linkedin" and the school were chosen on the first attempt
 * and kept in Workday's draft; on the second the box's input sat hidden under the chosen item and the click waited 30 s,
 * failing the run). "How did you hear" holds any entry of the employer's own list as an answer.
 */
export function promptHolds(chosen: string[], value: string, key: string) {
  if (chosen.length === 0) return false;
  return key === "how_heard" || Boolean(bestOption(chosen, value));
}

/** The entries a prompt box shows as chosen. */
async function promptChosen(block: Locator): Promise<string[]> {
  return block
    .evaluate((el) => [...el.querySelectorAll('[data-automation-id="selectedItem"], [data-automation-id="selectedItemList"] [role="option"], [data-automation-id="selectedItemList"] li')].map((item) => (item.textContent ?? "").replace(/\s+/g, " ").trim()).filter(Boolean))
    .catch(() => [] as string[]);
}

const HOW_HEARD = ["job board", "job portal", "job site", "online", "career site", "website", "linkedin", "naukri", "other"];

/**
 * A Workday prompt box ("How did you hear", Field of Study, skills): opened first, and the employer's own list chosen
 * from, following a list inside a list to the end (a category, then the source); only when the answer is not in that
 * list are its words typed as a search, the whole answer then shorter. 23 Nov: typing "Job" searched Workday's global
 * list of job sites (DXC), while opening the box showed DXC's own list with "Job Board".
 */
async function fillPrompt(page: Page, block: Locator, search: Locator, value: ResolvedValue) {
  const choose = (texts: string[]) =>
    bestOption(texts, value.value) ?? closestByWords(texts, value.value) ?? (value.key === "how_heard" ? HOW_HEARD.map((word) => texts.find((text) => norm(text).includes(word))).find(Boolean) : undefined);
  const chosen = async () => (await block.locator('[data-automation-id="selectedItem"]').count()) > 0;
  const click = async (text: string) => {
    // The popup's own layer takes pointer events over its entries; the last match is the popup's (a chosen item, if any,
    // comes first on the page). The entry with exactly this text, never one that merely contains it.
    if (!(await clickExact(page.locator('[data-automation-id="promptOption"]'), text, { force: true, last: true }))) throw new Error(`Workday's list for "${value.label.slice(0, 60)}" has no entry "${text}"`);
    await page.waitForTimeout(1200);
  };
  if (promptHolds(await promptChosen(block), value.value, value.key)) return;
  // An input covered by a chosen item takes no click: the box itself is pressed instead, never 30 s of waiting.
  await search.click({ timeout: 8000 }).catch(async () => {
    await block.locator('[data-automation-id="multiselectInputContainer"], [data-automation-id="promptIcon"], [data-uxi-widget-type="selectinput"]').first().click({ force: true, timeout: 8000 });
  });
  await page.waitForTimeout(1500);
  let texts = await promptEntries(page);
  // A work history entry (fillHistory) takes from the list as opened only the answer itself: 4 Dec, Fractal's Field of
  // Study opens on the first 100 subjects by alphabet, and "Computer Science and Engineering" took "Agricultural/
  // Biological Engineering and Bioengineering" by shared words; the words are searched for first.
  let pick = /^(work_experience|education)_\d/.test(value.key) ? bestOption(texts, value.value) : choose(texts);
  if (!pick) {
    const words = value.value.split(/\s+/).filter(Boolean);
    for (const query of [...new Set([value.value, words.slice(0, 2).join(" "), words[0]].filter(Boolean))]) {
      await typeInto(search, query);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(1500);
      // Enter takes a search's only match itself and hides the input under it (7 Dec, Genpact: the school was chosen,
      // and the next query's click waited 30 s on the hidden input). The answer is then in; anything else is refused.
      if (await chosen()) {
        await page.keyboard.press("Escape").catch(() => undefined);
        if (promptHolds(await promptChosen(block), value.value, value.key)) return;
        throw new Error(`Workday chose another entry than "${value.value.slice(0, 40)}" for "${value.label.slice(0, 60)}"`);
      }
      texts = await promptEntries(page);
      pick = choose(texts);
      if (pick) break;
    }
  }
  if (!pick) {
    await page.keyboard.press("Escape").catch(() => undefined);
    throw new NeedsAnswerError({ key: value.key, label: `${value.label} (nothing matched "${value.value.slice(0, 40)}")`, type: "text", required: value.required ?? true });
  }
  await click(pick);
  // A category opens its own list: the closest entry there, until the box shows a chosen item. Its first entry is
  // taken only for "How did you hear about us?"; a fact (a country, a citizenship) with no match there is asked.
  for (let level = 0; level < 3 && !(await chosen()); level += 1) {
    let inner = await promptEntries(page);
    if (inner.length === 0) break;
    let next = choose(inner);
    // 2 Dec, DXC: "Job Board" opened a list of boards, and its first, "104 Corporation", was sent. The board the job
    // came from is searched for in that list, then any other entry; the first entry only when there is nothing else.
    if (!next && value.key === "how_heard") {
      const board = (text: string) => /linkedin|naukri|indeed|glassdoor|other/i.exec(text)?.[0];
      next = inner.find((text) => board(text));
      const first = inner[0];
      for (const query of ["LinkedIn", "Naukri", "Indeed", "Other"]) {
        if (next) break;
        await typeInto(search, query);
        await page.keyboard.press("Enter");
        await page.waitForTimeout(1500);
        // 7 Dec, Genpact: Enter chose the only match, "Linkedin", and the next query ("Naukri") then waited 30 s to
        // click the input hidden under it. A search that chose its match ends the search.
        if (await chosen()) break;
        inner = await promptEntries(page);
        next = inner.find((text) => norm(text).includes(norm(query)));
      }
      if (await chosen()) break;
      // The search's own answer, or the list as it first opened.
      next ??= inner.length > 0 ? inner[0] : first;
    }
    if (!next) {
      await page.keyboard.press("Escape").catch(() => undefined);
      throw new NeedsAnswerError({ key: value.key, label: `${value.label} (nothing matched "${value.value.slice(0, 40)}")`, type: "text", required: value.required ?? true });
    }
    await click(next);
  }
  await page.keyboard.press("Escape").catch(() => undefined);
  if (!(await chosen())) throw new Error(`Workday did not take "${pick}" for "${value.label.slice(0, 60)}"`);
}

async function activeStep(page: Page) {
  return (await page.locator(id("progressBarActiveStep")).first().innerText().catch(() => "")).replace(/\s+/g, " ").trim();
}

async function footerText(page: Page) {
  return (await page.locator(id("pageFooterNextButton")).first().innerText().catch(() => "")).trim();
}

const WORKDAY_DOWN = /workday is currently unavailable|experiencing a service interruption/i;

export const workdayAdapter: AtsAdapter = {
  source: "workday",
  window: true,
  matches(url) {
    try {
      return HOST.test(new URL(url).hostname);
    } catch {
      return false;
    }
  },
  formUrl: ({ applyUrl }) => workdayFormUrl(applyUrl),

  async prepare(page, ctx) {
    const page1 = `${id("signInContent")}, ${id("pageFooterNextButton")}`;
    try {
      await page.locator(page1).first().waitFor({ state: "visible", timeout: 45000 });
    } catch {
      const text = await page.locator("body").innerText().catch(() => "");
      // Workday's own outage page (12 Dec, Apex: both tries inside three minutes met it): tried again later (runner.ts).
      if (WORKDAY_DOWN.test(text)) throw new SiteDownError("Workday is down for this company right now. Nothing was sent.");
      if (/doesn.t exist|no longer (available|accepting)|job (is )?(closed|filled)|not available/i.test(text)) throw new Error("This job is no longer open on Workday");
      throw new Error("Workday's application page did not load");
    }
    if (ctx.history) HISTORY.set(page, workdayHistory(ctx.history));
    await runAccountStep(ctx, "workday", workdayTenant(page.url()), workdayAccountPage(page));
    await page.locator(id("pageFooterNextButton")).first().waitFor({ state: "visible", timeout: 30000 });
  },

  inspect: readPage,

  async uploadFile(page, value, bytes) {
    const dir = join(tmpdir(), `wingman-${randomUUID()}`);
    await fs.mkdir(dir, { recursive: true });
    const path = join(dir, value.fileName ?? "resume.pdf");
    await fs.writeFile(path, bytes);
    const input = page.locator(`${value.selector} input[type="file"], input[data-automation-id="file-upload-input-ref"]`).first();
    await input.setInputFiles(path);
    // Workday shows the file once it is uploaded (and parses it into the page's sections on many tenants).
    await page.locator(`${id("file-upload-successful")}, ${id("file-upload-item")}`).first().waitFor({ state: "visible", timeout: 60000 }).catch(() => undefined);
    return async () => {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    };
  },
  attachesBySelector: true,

  async fill(page, values) {
    const filled: FilledField[] = HISTORY_LATER.get(page) ?? [];
    HISTORY_LATER.delete(page);
    for (const value of values) {
      if (value.type === "file") continue;
      try {
        await fillOne(page, value);
      } catch (error) {
        // An optional box that will not take its answer is left as it is and the page goes on (7 Dec, Morningstar: the
        // optional "gender identity" list never opened and failed the whole application). A required one still stops.
        if (value.required !== false) throw error;
        console.log(`workday: optional "${value.label.slice(0, 60)}" left empty (${error instanceof NeedsAnswerError ? "no matching entry" : "it did not open or take"})`);
        await page.keyboard.press("Escape").catch(() => undefined);
        continue;
      }
      filled.push({ key: value.key, label: value.label, value: value.value, source: value.source, selector: value.selector });
    }
    // Work history last: the runner uploads the resume before this fill, and Workday may fill the sections from it.
    filled.push(...(await fillHistory(page)));
    return filled;
  },

  // Save and Continue until a page with questions, or Review (null): the runner answers and fills each page.
  async nextStep(page) {
    for (let hop = 0; hop < 8; hop += 1) {
      // Questions that appeared after the answers on this page, or a required one that did not take: answered first.
      if (hop === 0) {
        const left = await leftOnPage(page);
        if (left.length > 0) return left;
      }
      if (/submit/i.test(await footerText(page))) return null;
      const before = await activeStep(page);
      await page.locator(id("pageFooterNextButton")).first().click();
      const until = Date.now() + 30000;
      let moved = false;
      let pressedPastAlerts = false;
      while (Date.now() < until) {
        await page.waitForTimeout(1000);
        if ((await activeStep(page)) !== before) {
          moved = true;
          break;
        }
        const errors = await errorText(page);
        // Warnings only: once more, as a person does after reading them.
        if (errors && onlyAlerts(errors) && !pressedPastAlerts) {
          pressedPastAlerts = true;
          await page.locator(id("pageFooterNextButton")).first().click();
          continue;
        }
        if (errors) throw new Error(`Workday did not accept "${before || "this page"}": ${errors.slice(0, 900)}`);
      }
      if (!moved) throw new Error(`Workday stayed on "${before || "this page"}" after Save and Continue`);
      await page.waitForTimeout(1500);
      if (/submit/i.test(await footerText(page))) return null;
      let fields = await readPage(page);
      // A page whose only questions were the work history sections: filled here, and what they left is answered.
      if (fields.length === 0) {
        const history = await fillHistory(page);
        if (history.length > 0) {
          HISTORY_LATER.set(page, [...(HISTORY_LATER.get(page) ?? []), ...history]);
          fields = await readPage(page);
        }
      }
      if (fields.length > 0) return fields;
    }
    return null;
  },

  async submit(page, ctx) {
    // Pages with no questions left before Review are passed here (the runner stops calling nextStep at the first null).
    for (let hop = 0; hop < 6 && !/submit/i.test(await footerText(page)); hop += 1) {
      const before = await activeStep(page);
      await page.locator(id("pageFooterNextButton")).first().click();
      await page.waitForTimeout(3000);
      let errors = await errorText(page);
      if (errors && onlyAlerts(errors) && (await activeStep(page)) === before) {
        await page.locator(id("pageFooterNextButton")).first().click();
        await page.waitForTimeout(3000);
        errors = await errorText(page);
      }
      if (errors && (await activeStep(page)) === before) throw new Error(`Workday did not accept "${before}": ${errors.slice(0, 900)}`);
    }
    if (!/submit/i.test(await footerText(page))) throw new Error("Workday's Review page with Submit did not appear");
    await ctx.markAttempted?.();
    await page.locator(id("pageFooterNextButton")).first().click();
    const until = Date.now() + 45000;
    while (Date.now() < until) {
      await page.waitForTimeout(1500);
      const body = (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ");
      const said = /application (has been )?submitted|successfully submitted|congratulations|thank you for (your )?appl/i.exec(body);
      if (said || (await visible(page, id("congratulationsPopup")))) return { confirmed: true, evidence: `Workday: "${(said?.[0] ?? "Congratulations").slice(0, 80)}"` };
      const errors = await errorText(page);
      if (errors && /submit/i.test(await footerText(page))) throw new RefusedError(`Workday did not take the application: ${errors.slice(0, 200)}. Nothing was sent.`);
    }
    throw new MaybeSentError("Workday showed no confirmation after Submit");
  },

  async confirmation(page) {
    const body = await page.locator("body").innerText().catch(() => "");
    const said = /application (has been )?submitted|successfully submitted|congratulations/i.exec(body);
    return said ? `Workday: "${said[0]}"` : null;
  },
};

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * A date answer as Workday's parts (month, day and year inputs; education dates are often a year alone). Takes
 * 2026-06-30, 2026-06, 06/2026, "June 2026" and a bare year (23 Nov, Fractal: "2026" for "To (Actual or Expected)").
 */
export function workdayDate(text: string): { year: string; month?: string; day?: string } | null {
  const t = text.trim();
  let m = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/.exec(t);
  if (m) return { year: m[1], month: m[2].padStart(2, "0"), day: m[3]?.padStart(2, "0") };
  m = /^(\d{1,2})\/(\d{4})$/.exec(t);
  if (m) return { year: m[2], month: m[1].padStart(2, "0") };
  m = /^([a-z]{3})[a-z]*\.?\s+(\d{4})$/i.exec(t);
  if (m && MONTHS.includes(m[1].toLowerCase())) return { year: m[2], month: String(MONTHS.indexOf(m[1].toLowerCase()) + 1).padStart(2, "0") };
  // Day first, as written in India (a date of birth saved as "06-08-2003", 23 Nov).
  m = /^(\d{1,2})[-./](\d{1,2})[-./](\d{4})$/.exec(t);
  if (m) return { year: m[3], month: m[2].padStart(2, "0"), day: m[1].padStart(2, "0") };
  m = /^(\d{4})$/.exec(t);
  if (m) return { year: m[1] };
  return null;
}
