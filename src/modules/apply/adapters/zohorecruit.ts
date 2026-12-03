import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page, Request, Response } from "playwright";
import { z } from "zod";
import type { AtsAdapter, FilledField, FormField, ResolvedValue, SubmitContext, SubmitResult } from "../adapter";
import { BotCheckError, CaptchaRejectedError, MaybeSentError, NoRetryError, NotSentError, WindowClosedError } from "../adapter";
import { canShowWindow, livePage } from "../browser";
import { modelUnavailable, readCaptcha } from "../captcha/ai";
import { captureZohoCaptcha, refreshZohoCaptcha, ZOHO_CAPTCHA } from "../captcha/detector";
import { assertJobOpen, dismissOverlays, firstVisible, friendlyError, inField } from "./common";
import { numberText } from "./workable";

/**
 * Zoho Recruit (Phase M, M13). A job page (`{company}.zohorecruit.in/jobs/<Portal>/<jobId>/<title>`) opens the guest
 * form on the same page with "I'm interested". The form is public JSON
 * (`/recruit/v2/public/Job_Openings/<jobId>/apply/<webform_id>`, the id from the job page's settings), so its fields are
 * read from there, as Workable's are. Every field sits in a row `div.crc-rec-form_<id>`: text, email, phone, website and
 * numbers are an `input[name=rec-form_<id>]`, a picklist is a `lyte-dropdown#<id>` whose list is appended to the body
 * (`lyte-drop-body#<api_name>`), a yes/no is a `lyte-checkbox` around `input#rec-form_<id>`, and the resume is
 * `input[type=file][name=rec-form_<attachmentId>_file]`.
 *
 * Survey of 30 India portals (17 Nov): 20 forms carry an image CAPTCHA, 6 add an assessment page after the form, none
 * requires the education or experience tables. Since 21 Nov (owner) the worker reads the CAPTCHA, as on Keka
 * (../captcha: the image drawn from the page, read by the model, typed), and presses Submit itself. An image that does
 * not load or does not read as text is refreshed and read again, never submitted blank; a CAPTCHA Zoho refuses starts the
 * run again from the form with a new one (CaptchaRejectedError, runner.ts). When the model cannot be used, or no read
 * worked, the form goes to a person in the window (a handoff, lib/queue.ts HANDOFF_BOARDS), as it did before. A form
 * without a CAPTCHA is submitted by the worker. Either way the application leaves as a POST to
 * `/recruit/v2/public/Job_Openings/<jobId>/apply/<webform_id>`, and Zoho's answer to it decides the outcome.
 */

const APPLY_POST = /\/recruit\/v2\/public\/Job_Openings\/\d+\/apply\/\d+(?:[?#]|$)/;
const CAPTCHA_INPUT = ZOHO_CAPTCHA.input;
const INTERESTED = ["button:has-text(\"I'm interested\")", "text=\"I'm interested\"", "button:has-text('Apply')"];

const idSchema = z.union([z.string(), z.number()]).transform(String);
const fieldSchema = z.object({
  api_name: z.string(),
  field_label: z.string(),
  data_type: z.string(),
  required: z.boolean().nullish(),
  id: idSchema,
  pick_list_values: z.array(z.object({ display_value: z.string() })).nullish(),
});
const attachmentSchema = z.object({ id: idSchema, api_name: z.string().nullish(), field_label: z.string().nullish(), required: z.boolean().nullish() });
const formSchema = z.object({
  meta: z.object({ assessment_id: z.unknown().nullish() }).passthrough().nullish(),
  webforms: z
    .array(z.object({ sections: z.array(z.object({ display_label: z.string().nullish(), fields: z.array(z.unknown()).nullish(), attachmenttypes: z.array(z.unknown()).nullish() })) }))
    .min(1),
});

// The fixed fields, by the api_name Zoho gives them: the answer key each is.
const HINTS: Record<string, string> = { First_Name: "first_name", Last_Name: "last_name", Email: "email", Mobile: "phone", Phone: "phone", City: "city" };
const TEXT_TYPES = new Set(["text", "email", "website", "phone"]);
const NUMBER_TYPES = new Set(["double", "integer", "currency", "decimal", "bigint", "percent"]);

export type ZohoForm = { fields: FormField[]; captcha: boolean; assessment: boolean };

const row = (id: string) => `.crc-rec-form_${id}`;
const idOf = (selector: string) => selector.match(/crc-rec-form_(\d+)|rec-form_(\d+)_file/)?.slice(1).find(Boolean) ?? "";

type ZohoField = z.infer<typeof fieldSchema>;

/**
 * The experience table's row as entry fields, by the ids history.ts answers from the resume (as SmartRecruiters'), each
 * naming its table and column: `[data-sa-entry="experience"][id="sr-exp-title"][data-zr-table=<id>][data-zr-col=<id>]`.
 * None is required: the table is optional, and fillExperienceRow adds the row only when the resume gives the title,
 * company and start. Not an experience table, or one without those columns: nothing.
 */
function experienceEntries(section: { display_label?: string | null }, tableId: string, items: ZohoField[]): FormField[] {
  const table = items.find((field) => field.id === tableId);
  if (!/experience|employment|work history/i.test(`${section.display_label ?? ""} ${table?.api_name ?? ""}`)) return [];
  const column = (test: (field: ZohoField) => boolean) => items.find((field) => field.id !== tableId && test(field));
  const title = column((field) => field.data_type === "text" && /title|occupation|designation|role|position/i.test(field.field_label));
  const company = column((field) => field.data_type === "text" && /company|employer|organi[sz]ation/i.test(field.field_label));
  const duration = column((field) => field.data_type === "monthrange");
  if (!title || !company || !duration) return [];
  const entry = (id: string, col: string, label: string): FormField => ({
    selector: `[data-sa-entry="experience"][id="${id}"][data-zr-table="${tableId}"][data-zr-col="${col}"]`,
    label,
    type: "text",
    required: false,
  });
  return [
    entry("sr-exp-title", title.id, "Experience entry: job title (most recent role)"),
    entry("sr-exp-company", company.id, "Experience entry: company"),
    entry("sr-exp-from", duration.id, "Experience entry: start date (YYYY-MM-DD)"),
    entry("sr-exp-to", duration.id, "Experience entry: end date (YYYY-MM-DD, or present)"),
  ];
}

const ENTRY = /^\[data-sa-entry="experience"\]\[id="([^"]+)"\]\[data-zr-table="(\d+)"\]\[data-zr-col="(\d+)"\]$/;

/** Zoho's form JSON → the FormField shape the runner resolves (selectors on the rendered form). */
export function fromZoho(body: unknown): ZohoForm {
  const parsed = formSchema.parse(body);
  const fields: FormField[] = [];
  let captcha = false;
  for (const section of parsed.webforms[0].sections) {
    const items = (section.fields ?? []).map((item) => fieldSchema.safeParse(item)).flatMap((result) => (result.success ? [result.data] : []));
    // The education and experience tables (a `tabular` field and the columns after it): rows are added with "Add". The
    // table itself is never required (3 Dec, Radcube: no `required` on the table, only on its columns, which bind a row
    // once added; until then the run stopped on them, 10 times). The experience table gets one row, the most recent
    // role, from the resume (entry fields answered by history.ts, added by fillExperienceRow); any other table is left.
    const table = items.find((field) => field.data_type === "tabular");
    if (table) {
      fields.push(...experienceEntries(section, table.id, items));
      continue;
    }
    for (const field of items) {
      const label = field.field_label.replace(/\s+/g, " ").trim();
      const required = field.required === true;
      const hintKey = HINTS[field.api_name];
      const type = field.data_type;
      if (type === "captcha") {
        captcha = true;
        continue;
      }
      if (TEXT_TYPES.has(type)) fields.push({ selector: row(field.id), label, type: "text", required, hintKey });
      else if (NUMBER_TYPES.has(type)) fields.push({ selector: row(field.id), label, type: "number", required });
      else if (type === "textarea") fields.push({ selector: row(field.id), label, type: "textarea", required });
      else if (type === "boolean") fields.push({ selector: row(field.id), label, type: "checkbox", required });
      else if (type === "picklist") {
        const options = (field.pick_list_values ?? []).map((option) => option.display_value.replace(/\s+/g, " ").trim()).filter((option) => option && option !== "-None-");
        fields.push({ selector: row(field.id), label, type: "select", required, options });
      } else if (required) {
        // A multi-select, date, lookup or anything else not seen on the 30 forms read: asked of no one, never guessed.
        throw new NoRetryError(`This Zoho Recruit form requires "${label}" (${type}), which the agent cannot fill yet. Apply on the company's site.`);
      }
    }
    for (const item of section.attachmenttypes ?? []) {
      const parsedAttachment = attachmentSchema.safeParse(item);
      if (!parsedAttachment.success) continue;
      const attachment = parsedAttachment.data;
      const label = (attachment.field_label ?? attachment.api_name ?? "Attachment").trim();
      const selector = `input[type=file][name="rec-form_${attachment.id}_file"]`;
      if (attachment.api_name === "RESUME" || /resume|\bcv\b/i.test(label)) fields.push({ selector, label, type: "file", required: attachment.required === true, hintKey: "resume" });
      // Any other file a form asks for: asked, never guessed (the runner has no file but the resume).
      else if (attachment.required) fields.push({ selector, label, type: "file", required: true });
    }
  }
  return { fields, captcha, assessment: Boolean(parsed.meta?.assessment_id) };
}

/** Zoho's cookie banner is a plain element, not a button: its non-essential cookies are declined. */
async function declineCookies(page: Page) {
  const decline = page.getByText("Decline non-essential", { exact: true }).first();
  if (await decline.isVisible().catch(() => false)) {
    await decline.click({ timeout: 3000 }).catch(() => undefined);
    await page.waitForTimeout(300);
  }
  await dismissOverlays(page);
}

// What each open page's form carries, for submit (a CAPTCHA is read and typed before Submit).
const formsSeen = new WeakMap<Page, ZohoForm>();

async function readFields(page: Page): Promise<FormField[]> {
  await declineCookies(page);
  if ((await page.locator('[class*="crc-rec-form_"]').count()) === 0) {
    const interested = await firstVisible(page, INTERESTED, 30000);
    if (!interested) {
      await assertJobOpen(page);
      throw new Error("The Zoho Recruit job page has no \"I'm interested\" button");
    }
    await interested.click();
    await page.locator('[class*="crc-rec-form_"]').first().waitFor({ timeout: 30000 });
  }
  const body = await page.evaluate(async () => {
    const html = document.documentElement.innerHTML;
    const webform = html.match(/webform_id(?:\\?"|&quot;|&#34;)\s*:\s*(?:\\?"|&quot;|&#34;)(\d+)/)?.[1];
    const [, , portal, jobId] = location.pathname.split("/");
    if (!webform || !jobId) return null;
    const response = await fetch(`/recruit/v2/public/Job_Openings/${jobId}/apply/${webform}?pagename=${encodeURIComponent(portal ?? "Careers")}&source=CareerSite`, { headers: { Accept: "application/json" } });
    return response.ok ? response.json() : null;
  });
  if (!body) throw new Error("Zoho Recruit did not return this job's form");
  const form = fromZoho(body);
  if (form.assessment) throw new NoRetryError("This Zoho Recruit job continues to an assessment after the form, which the agent cannot fill yet. Apply on the company's site.");
  // Only what the page really shows. A required field the page does not show is a selector the form outgrew: the run
  // stops here rather than leaving it empty for Zoho to refuse.
  const shown: FormField[] = [];
  const missing: string[] = [];
  for (const field of form.fields) {
    const entry = field.selector.match(ENTRY);
    // An entry has no element until its row is added: it counts while its table's "Add" is on the page.
    if (entry) {
      if ((await addButton(page, entry[2]).count()) > 0) shown.push(field);
      continue;
    }
    if ((await page.locator(field.selector).count()) > 0) shown.push(field);
    else if (field.required) missing.push(field.label);
  }
  if (missing.length > 0) throw new Error(`The Zoho Recruit form's required fields were not found on the page: ${missing.slice(0, 5).join(", ")}`);
  formsSeen.set(page, { ...form, captcha: form.captcha || (await page.locator(CAPTCHA_INPUT).count()) > 0 });
  return shown;
}

const norm = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

function pickIndex(options: string[], wanted: string) {
  const target = norm(wanted).replace(/\.$/, "");
  const list = options.map((option) => norm(option).replace(/\.$/, ""));
  const exact = list.indexOf(target);
  if (exact >= 0) return exact;
  const starts = list.findIndex((option) => option.startsWith(target));
  return starts >= 0 ? starts : list.findIndex((option) => option.includes(target));
}

/** The phone box sits beside a dial-code picker already on India (+91): the national number only. */
function nationalNumber(value: string) {
  const digits = value.replace(/[^\d+]/g, "");
  return digits.replace(/^\+?91(?=\d{10}$)/, "").replace(/^0(?=\d{10}$)/, "");
}

/** A typed value must still be in the box after typing; an empty box here would only show up as Zoho's refusal. */
async function readBack(input: ReturnType<Page["locator"]>, expected: string) {
  const now = ((await input.inputValue().catch(() => "")) ?? "").trim();
  const digits = (text: string) => text.replace(/\D/g, "");
  const short = expected.trim().length <= 60;
  if (!now || (short && digits(expected).length > 0 && digits(now) !== digits(expected) && now !== expected.trim())) throw new Error(`the box kept "${now.slice(0, 30)}" instead of the answer`);
}

const centre = (locator: ReturnType<Page["locator"]>) => locator.evaluate((element) => element.scrollIntoView({ block: "center" })).catch(() => undefined);

/**
 * A picklist: the dropdown's `role=combobox` opens a list appended to the body (`lyte-drop-body#<api_name>`, named by
 * the combobox's aria-controls) of `lyte-drop-item`s; the pick shows in the dropdown's `lyte-drop-button`. A click that
 * misses falls back to a DOM click on the item, as on Workable.
 */
async function fillPicklist(page: Page, value: ResolvedValue) {
  const dropdown = page.locator(`lyte-dropdown[id="${idOf(value.selector)}"]`).first();
  return chooseOption(page, dropdown, value.label, value.value, (texts) => pickIndex(texts, value.value));
}

/** One `lyte-dropdown` (a picklist, or a month or year of a work duration): the option `pick` chooses, read back. */
async function chooseOption(page: Page, dropdown: ReturnType<Page["locator"]>, label: string, wanted: string, pick: (texts: string[]) => number) {
  const trigger = dropdown.locator('[role="combobox"]').first();
  const shown = async () => ((await dropdown.locator("lyte-drop-button").first().innerText().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await centre(trigger);
    if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click({ timeout: 5000 });
    const controls = await trigger.getAttribute("aria-controls");
    const items = page.locator(controls ? `lyte-drop-body[id="${controls}"] lyte-drop-item` : "lyte-drop-box lyte-drop-item");
    await items.first().waitFor({ state: "attached", timeout: 5000 });
    const texts = (await items.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
    const index = pick(texts);
    if (index < 0 || texts[index] === "-None-") {
      await page.keyboard.press("Escape").catch(() => undefined);
      throw new Error(`No option "${wanted}" for "${label}" (the list shows: ${texts.filter((text) => text !== "-None-").slice(0, 6).join(" | ")})`);
    }
    if (attempt < 2) await items.nth(index).click({ timeout: 5000 }).catch(() => undefined);
    else await items.nth(index).evaluate((element) => (element as HTMLElement).click()).catch(() => undefined);
    await page.waitForTimeout(300);
    if ((await trigger.getAttribute("aria-expanded")) === "true") await page.keyboard.press("Escape").catch(() => undefined);
    if (norm(await shown()) === norm(texts[index])) return texts[index];
  }
  throw new Error(`the box kept "${(await shown()).slice(0, 30)}" instead of the answer`);
}

const addButton = (page: Page, tableId: string) => page.locator(`button[id^="crc-tabular-add-btn-"][id$="_${tableId}"]`).first();

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** "2026-05-01" (history.ts's dates) → its year and month. */
function isoParts(value: string | undefined) {
  const match = value?.trim().match(/^(\d{4})-(\d{2})/);
  return match ? { year: match[1], month: Number(match[2]) } : null;
}

/**
 * The experience table's one row (3 Dec, Radcube): "Add" opens row n, whose title and company are
 * `input[name=<column>_<n>]`, whose work duration is four dropdowns (`lyte-dropdown#cxd-<column>_<n>_{from,to}_{month,year}`)
 * and whose "I currently work here" is the row's checkbox. Added only when the resume gives the title, company, start and
 * an end or "present"; the table is optional, so a row that cannot be completed is deleted again and the form goes
 * without it (Zoho's answer to the Submit still decides the outcome).
 */
async function fillExperienceRow(page: Page, entries: ResolvedValue[]): Promise<FilledField[]> {
  const part = (id: string) => entries.find((value) => value.selector.match(ENTRY)?.[1] === id);
  const title = part("sr-exp-title");
  const company = part("sr-exp-company");
  const from = part("sr-exp-from");
  const to = part("sr-exp-to");
  const start = isoParts(from?.value);
  const current = /^present$/i.test(to?.value.trim() ?? "");
  const end = current ? null : isoParts(to?.value);
  if (!title?.value.trim() || !company?.value.trim() || !from || !start || !to || (!current && !end)) return [];
  const [, , tableId] = title.selector.match(ENTRY)!;
  const column = (value: ResolvedValue) => value.selector.match(ENTRY)![3];
  const section = page.locator(`[class*="crc-section-"][class*="_${tableId}"]`).first();
  const rowsBefore = await section.locator(`input[name^="${column(title)}_"]`).count();
  const add = addButton(page, tableId);
  await centre(add);
  await add.click({ timeout: 5000 });
  const titleBox = section.locator(`input[name^="${column(title)}_"]`).nth(rowsBefore);
  await titleBox.waitFor({ timeout: 5000 });
  const n = (await titleBox.getAttribute("name"))?.split("_").pop() ?? "1";
  try {
    for (const value of [title, company]) {
      await inField(value.label, async () => {
        const box = section.locator(`input[name="${column(value)}_${n}"]`).first();
        await centre(box);
        await box.fill(value.value.trim());
        await readBack(box, value.value.trim());
      });
    }
    const duration = column(from);
    const dropdown = (side: "from" | "to", unit: "month" | "year") => section.locator(`lyte-dropdown[id="cxd-${duration}_${n}_${side}_${unit}"]`).first();
    // Months may show as "May", "Jan" or a number: matched on the first three letters, or the number.
    const month = (value: number) => (texts: string[]) => texts.findIndex((text) => norm(text).slice(0, 3) === MONTHS[value - 1].slice(0, 3) || Number(norm(text)) === value);
    const year = (value: string) => (texts: string[]) => texts.findIndex((text) => norm(text) === value);
    const setDate = (side: "from" | "to", date: { year: string; month: number }, label: string) =>
      inField(label, async () => {
        await chooseOption(page, dropdown(side, "month"), label, MONTHS[date.month - 1], month(date.month));
        await chooseOption(page, dropdown(side, "year"), label, date.year, year(date.year));
      });
    await setDate("from", start, from.label);
    // A current role: the row's "I currently work here" box; a form without one gets this month as the end.
    const now = new Date();
    const currentBox = section.locator(`.crc-tabular-boolean input[type=checkbox][name$="_${n}"]`).first();
    if (current && (await currentBox.count()) > 0) {
      await inField(to.label, async () => {
        const label = section.locator(`.crc-tabular-boolean lyte-checkbox[id$="_${n}_tab"] label`).first();
        for (let attempt = 0; attempt < 2 && !(await currentBox.isChecked()); attempt += 1) {
          await centre(label);
          await label.click({ timeout: 5000 }).catch(() => currentBox.evaluate((element) => (element as HTMLInputElement).click()));
          await page.waitForTimeout(200);
        }
        if (!(await currentBox.isChecked())) throw new Error("the box stayed unticked");
      });
    } else {
      await setDate("to", end ?? { year: String(now.getFullYear()), month: now.getMonth() + 1 }, to.label);
    }
  } catch (error) {
    // The optional row is taken out again rather than sent half filled.
    await section.locator("button.tabular-delect-btn").nth(rowsBefore).click({ timeout: 5000 }).catch(() => undefined);
    console.warn(`zoho: experience row left out (${error instanceof Error ? error.message.split("\n")[0].slice(0, 120) : "failed"})`);
    return [];
  }
  return [title, company, from, to].map((value) => ({ key: value.key, label: value.label, value: value.value, source: value.source, selector: value.selector, basis: value.basis }));
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A text-like field, in the three shapes Zoho draws (17 Nov): an `input|textarea[name=rec-form_<id>]`; the skills box
 * (`rec-skills-component`, one tag per skill, each added with Enter); or a box with suggestions (`lyte-autocomplete`,
 * City and State, no name), typed key by key so its search runs, and its suggestion taken when one matches.
 */
async function fillTextLike(page: Page, value: ResolvedValue, text: string) {
  const id = idOf(value.selector);
  const named = page.locator(`[name="rec-form_${id}"]`).first();
  if ((await named.count()) > 0) {
    await centre(named);
    await named.fill("");
    await named.fill(text);
    await readBack(named, text);
    return text;
  }
  const holder = page.locator(row(id)).first();
  const skills = holder.locator("rec-skills-component input").first();
  if ((await skills.count()) > 0) {
    // Typed key by key: the box adds a tag (`li.skl-selected-skill-li`) on Enter only after real key input (17 Nov: an
    // instant fill left it empty). It matches against Zoho's skills list: "Python" is kept, a sentence is not, so an
    // optional box that keeps nothing is left empty and only a required one stops the run.
    const items = text.split(/\s*[,;\n]\s*/).map((item) => item.trim()).filter((item) => item && item.length <= 40).slice(0, 15);
    await centre(skills);
    for (const item of items) {
      await skills.click();
      await skills.pressSequentially(item, { delay: 20 });
      await skills.press("Enter");
      await page.waitForTimeout(250);
    }
    const kept = (await holder.locator("li.skl-selected-skill-li").allInnerTexts()).map((tag) => tag.trim()).filter(Boolean);
    if (kept.length === 0 && value.required) throw new Error("the skills box did not keep the skills");
    return kept.join(", ");
  }
  const box = holder.locator('input[type="text"]:not([readonly]), textarea').first();
  if ((await box.count()) === 0) throw new Error("no box to type into on this row");
  await centre(box);
  await box.fill("");
  await box.pressSequentially(text, { delay: 30 });
  await page.waitForTimeout(900);
  const suggestion = page.locator('lyte-drop-box lyte-drop-item:visible, [role="listbox"] [role="option"]:visible').filter({ hasText: new RegExp(`^\\s*${escapeRegex(text)}`, "i") }).first();
  if (await suggestion.isVisible().catch(() => false)) await suggestion.click({ timeout: 3000 }).catch(() => undefined);
  else await box.press("Tab").catch(() => undefined);
  await readBack(box, text);
  return ((await box.inputValue().catch(() => text)) ?? text).trim() || text;
}

/** A yes/no: the `lyte-checkbox` label is clicked until the box says what the answer says. */
async function fillCheckbox(page: Page, value: ResolvedValue) {
  const id = idOf(value.selector);
  const want = /^(yes|true|y|1|agree|i agree|accept|accepted|checked)$/i.test(value.value.trim());
  // The id sits on the input in one form and only on the component in another: the row's one checkbox either way.
  const box = page.locator(`${row(id)} input[type=checkbox]`).first();
  const label = page.locator(`${row(id)} lyte-checkbox label`).first();
  for (let attempt = 0; attempt < 2 && (await box.isChecked()) !== want; attempt += 1) {
    await centre(label);
    await label.click({ timeout: 5000 }).catch(() => box.evaluate((element) => (element as HTMLInputElement).click()));
    await page.waitForTimeout(200);
  }
  if ((await box.isChecked()) !== want) throw new Error(`the box stayed ${want ? "unticked" : "ticked"}`);
  return want ? "Yes" : "No";
}

/** Attach the resume to the form's own file field and wait for its name to show in that row (Zoho uploads it at once). */
async function attachFile(page: Page, value: ResolvedValue, bytes: Uint8Array) {
  const name = value.fileName ?? "resume.pdf";
  const dir = await mkdtemp(join(tmpdir(), "swipeapply-"));
  const cleanup = async () => {
    await rm(dir, { recursive: true, force: true });
  };
  try {
    const file = join(dir, name);
    await writeFile(file, bytes);
    await page.locator(value.selector).first().setInputFiles(file);
    const holder = page.locator(row(idOf(value.selector))).first();
    await holder.filter({ hasText: name }).first().waitFor({ timeout: 60000 });
    // The upload is a request of its own (`/recruit/v2/public/Attachments`): a moment for it before anything else.
    await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => undefined);
    return cleanup;
  } catch (error) {
    await cleanup();
    throw new Error(`Resume upload failed: ${error instanceof Error ? error.message.split("\n")[0] : "no confirmation"}`);
  }
}

export const CONFIRMATION = /thank you for (applying|your (application|interest))|application (has been |was )?(successfully )?(submitted|received)|successfully (applied|submitted)|you have (already|successfully) applied/i;

async function successShown(page: Page) {
  const body = await page.locator("body").innerText().catch(() => "");
  const match = body.match(CONFIRMATION);
  // The form's own words are never the answer: its Submit button must be gone.
  if (match && !(await page.locator('[class*="crc-rec-form_"]').first().isVisible().catch(() => false))) return `text "${match[0]}"`;
  return null;
}

/** The form's own error lines after a Submit that did not leave (a required field, a wrong CAPTCHA). */
async function formErrors(page: Page) {
  const texts = await page
    .locator('.crc-form-row [class*="error" i]:visible, .crc-captcha [class*="error" i]:visible, .lyteErrorMessage:visible, [class*="errorMsg" i]:visible')
    .allInnerTexts()
    .catch(() => [] as string[]);
  return [...new Set(texts.map((text) => text.replace(/\s+/g, " ").trim()).filter(Boolean))].slice(0, 5);
}

/** `code`: Zoho's error code when it gave one (a wrong CAPTCHA may be named only there). */
export type ZohoReply = { kind: "sent" | "refused" | "unknown"; status: number; reason: string; code?: string };

/**
 * Zoho's answer to the application's POST. Its API answers `{ data: [{ code, status, message }] }` or a top-level
 * `{ code, status, message }`: a 2xx without an error status is the application received; an error status or a 4xx is a
 * refusal with its words, unless they say the candidate already applied (the application on file: sent). Anything else
 * is unknown. Only the words are kept, never the body.
 */
export function readZohoReply(status: number, body: string): ZohoReply {
  let reason = "";
  let failed = false;
  let code = "";
  try {
    const json = JSON.parse(body) as Record<string, unknown>;
    const first = (Array.isArray(json.data) ? (json.data[0] as Record<string, unknown> | undefined) : undefined) ?? json;
    const statusWord = String(first.status ?? json.status ?? "").toLowerCase();
    code = String(first.code ?? json.code ?? "").toUpperCase();
    reason = String(first.message ?? json.message ?? "");
    failed = statusWord === "error" || (code !== "" && code !== "SUCCESS");
  } catch {
    reason = "";
  }
  reason = reason.replace(/\s+/g, " ").trim().slice(0, 160);
  const coded = code && code !== "SUCCESS" ? { code: code.slice(0, 60) } : {};
  if (/already (applied|submitted|exists)|duplicate (application|candidate)/i.test(reason)) return { kind: "sent", status, reason };
  if (status >= 200 && status < 300 && !failed) return { kind: "sent", status, reason };
  if ((status >= 400 && status < 500) || failed) return { kind: "refused", status, reason, ...coded };
  return { kind: "unknown", status, reason, ...coded };
}

const AUTO_WAIT_MS = 90000;
const PERSON_WAIT_MS = 15 * 60 * 1000;
// Images read in one window before the CAPTCHA goes to a person: the first, then new ones by Zoho's refresh button.
const CAPTCHA_READS = 3;
// Zoho's CAPTCHA has 6 characters: all 19 images read on 11 portals (21 Nov). The two wrong reads in a 5-form dry run
// were one character short and one long, so a read of any other length is refused and a new image read instead.
const CAPTCHA_LENGTH = 6;
// What Zoho's answer or the form says about a wrong CAPTCHA (its words are not known for certain: "captcha" anywhere).
const CAPTCHA_WORDS = /captcha|image text/i;

type CaptchaRead = { typed: true } | { person: string };

/**
 * Zoho's CAPTCHA read by the model and typed into its box (21 Nov, owner: as Keka). An image that has not loaded, is
 * blank, or reads as anything but 6 letters and digits is refreshed and read again; a slow or failed read too. After
 * CAPTCHA_READS, or at once when the model cannot be used (no key, a refused key), the CAPTCHA goes to a person.
 * Nothing is ever typed but a clean read, so the form is never submitted with a blank or junk CAPTCHA.
 */
export async function typeZohoCaptcha(page: Page): Promise<CaptchaRead> {
  const input = page.locator(CAPTCHA_INPUT).first();
  let why = "The CAPTCHA image did not load";
  for (let read = 0; read < CAPTCHA_READS; read += 1) {
    if (read > 0) await refreshZohoCaptcha(page);
    const image = await captureZohoCaptcha(page);
    if (!image) {
      why = "The CAPTCHA image did not load";
      continue;
    }
    let text: string | null;
    try {
      text = await readCaptcha(image, { length: CAPTCHA_LENGTH });
    } catch (error) {
      if (modelUnavailable(error)) return { person: "The agent's CAPTCHA reader is not available" };
      why = `The agent could not read the CAPTCHA (${friendlyError(error)})`;
      continue;
    }
    if (!text) {
      why = "The agent could not read the CAPTCHA";
      continue;
    }
    await centre(input);
    await input.fill(text);
    if (((await input.inputValue().catch(() => "")) ?? "") !== text) {
      why = "The CAPTCHA box did not keep what the agent read";
      continue;
    }
    return { typed: true };
  }
  return { person: `${why} after ${CAPTCHA_READS} images` };
}

/** The form as Zoho showed it, kept with a refusal (the window may be closed before the run stops). */
const shot = (page: Page) => page.screenshot({ type: "jpeg", quality: 72, fullPage: true, timeout: 10000 }).catch(() => undefined);

async function submitZoho(page: Page, ctx: SubmitContext): Promise<SubmitResult> {
  await declineCookies(page);
  const button = await firstVisible(page, ["form button[type=submit]", "button[type=submit]"], 20000);
  if (!button) throw new NoRetryError("The Submit button never appeared on the Zoho Recruit form. Open the form and submit it yourself.");
  const captcha = formsSeen.get(page)?.captcha ?? (await page.locator(CAPTCHA_INPUT).count()) > 0;
  let posted = false;
  const stopWatching = zohoAdapter.watchSubmit!(page, () => {
    posted = true;
  });
  let reply: ZohoReply | null = null;
  const context = page.context();
  const onResponse = (response: Response) => {
    if (response.request().method() !== "POST" || !APPLY_POST.test(response.url())) return;
    void response
      .text()
      .catch(() => "")
      .then((body) => {
        reply = readZohoReply(response.status(), body);
      });
  };
  context.on("response", onResponse);
  // A person already holds this application (ctx.person): they type any CAPTCHA and press Submit, as before 21 Nov.
  let withPerson = Boolean(ctx.person);
  let deadline = Date.now() + (withPerson ? PERSON_WAIT_MS : AUTO_WAIT_MS);
  // The CAPTCHA in the box is the agent's read: Zoho refusing it starts the run again from the form.
  let agentRead = false;
  const askPerson = async (what: string) => {
    if (!ctx.handoff || !canShowWindow()) throw new BotCheckError(`${what}. Nothing was sent.`);
    withPerson = true;
    agentRead = false;
    deadline = Date.now() + PERSON_WAIT_MS;
    await ctx.announceHandoff?.(`${what}: finish it in the Chrome window on your computer, then press Submit Application`);
  };
  const press = async () => {
    try {
      await button.click({ timeout: 15000 });
    } catch (error) {
      throw new NotSentError(`Could not press Submit on the Zoho Recruit form: ${friendlyError(error)}`);
    }
  };
  try {
    await page.bringToFront().catch(() => undefined);
    await centre(button);
    if (captcha && withPerson) {
      if (!ctx.handoff || !canShowWindow()) throw new BotCheckError("This Zoho Recruit form has a CAPTCHA, which a person types at a worker with a screen. Nothing was sent.");
      await page.locator(CAPTCHA_INPUT).first().focus().catch(() => undefined);
      await ctx.announceHandoff?.("Zoho Recruit's form is filled: type the CAPTCHA in the Chrome window on your computer, then press Submit Application");
    } else if (captcha) {
      // The worker reads the CAPTCHA and presses Submit (21 Nov, as Keka); in the form's window, as every handoff board.
      if (!ctx.handoff) throw new BotCheckError("This Zoho Recruit form has a CAPTCHA, which is read in the form's window at a worker that opens one. Nothing was sent.");
      const read = await typeZohoCaptcha(page);
      if ("typed" in read) {
        agentRead = true;
        await press();
      } else {
        await page.locator(CAPTCHA_INPUT).first().fill("").catch(() => undefined);
        await page.locator(CAPTCHA_INPUT).first().focus().catch(() => undefined);
        await askPerson(`${read.person}, so the CAPTCHA is yours to type`);
      }
    } else if (withPerson) {
      await ctx.announceHandoff?.("Check the Zoho Recruit form in the Chrome window on your computer and press Submit Application");
    } else {
      await press();
    }
    const pressedAt = Date.now();
    for (;;) {
      const answer = reply as ZohoReply | null;
      if (answer?.kind === "sent") return { confirmed: true, evidence: `Zoho Recruit answered ${answer.status} to the application${answer.reason ? `: ${answer.reason}` : ""}` };
      if (answer?.kind === "refused") {
        reply = null;
        posted = false;
        const what = `Zoho Recruit refused the submission (${answer.status}${answer.reason ? `: ${answer.reason}` : ""})`;
        const aboutCaptcha = CAPTCHA_WORDS.test(`${answer.reason} ${answer.code ?? ""}`);
        // The agent's read refused: nothing was sent, and the run starts again from the form with a new CAPTCHA.
        if (aboutCaptcha && agentRead) {
          throw new CaptchaRejectedError(`Zoho Recruit did not accept the CAPTCHA the agent read (${answer.status}${answer.reason ? `: ${answer.reason}` : ""}), so nothing was sent.`, await shot(livePage(page) ?? page));
        }
        // A wrong CAPTCHA a person typed is typed again by them in the same window; any other refusal ends the run.
        if (!(withPerson && aboutCaptcha) || !livePage(page)) throw new NotSentError(`${what}. Nothing was sent.`);
      }
      const live = livePage(page);
      if (!live) {
        if (posted) throw new MaybeSentError("The Zoho Recruit window closed after the form was sent, before Zoho answered. Check your email before applying again.");
        throw new WindowClosedError("The Zoho Recruit window was closed before the form was sent. Nothing was sent.");
      }
      const evidence = posted ? await successShown(live) : null;
      if (evidence) return { confirmed: true, evidence };
      if (!posted && !withPerson && Date.now() - pressedAt > 6000) {
        const errors = await formErrors(live);
        // A wrong CAPTCHA said on the form rather than in an answer: the same rerun as above.
        if (agentRead && errors.some((line) => CAPTCHA_WORDS.test(line))) {
          throw new CaptchaRejectedError(`Zoho Recruit did not accept the CAPTCHA the agent read (${errors.join("; ")}), so nothing was sent.`, await shot(live));
        }
        if (errors.length > 0) throw new NotSentError(`Zoho Recruit did not take the form: ${errors.join("; ")}`);
      }
      if (Date.now() >= deadline) {
        if (posted) throw new MaybeSentError("Submit was pressed but Zoho Recruit did not answer. Check your email before applying again.");
        if (!withPerson) {
          await askPerson("Nothing reached Zoho Recruit after the worker pressed Submit");
          continue;
        }
        throw new NotSentError("Submit was not pressed within 15 minutes. Nothing was sent; press Retry when you are ready.");
      }
      if (await ctx.cancelled?.()) {
        if (posted) throw new MaybeSentError("Cancelled after the form was sent to Zoho Recruit, before it answered. Check your email before applying again.");
        throw new WindowClosedError("Cancelled by you before the form was sent. Nothing was sent.");
      }
      await live.waitForTimeout(1000).catch(() => undefined);
    }
  } finally {
    stopWatching();
    context.off("response", onResponse);
  }
}

export const zohoAdapter: AtsAdapter = {
  source: "zohorecruit",
  matches(url: string) {
    return /^https:\/\/[a-z0-9-]+\.zohorecruit\.(in|com|eu|com\.au|jp)\//i.test(url);
  },
  // Upload first: Zoho may fill fields from the resume; our values are typed after.
  uploadFirst: true,
  uploadFile: attachFile,
  attachesBySelector: true,
  inspect(page: Page) {
    return readFields(page);
  },
  async fill(page, values) {
    const filled: FilledField[] = [];
    await declineCookies(page);
    const entries = values.filter((value) => ENTRY.test(value.selector));
    for (const value of values) {
      if (value.type === "file" || ENTRY.test(value.selector)) continue;
      const written = await inField(value.label, async () => {
        if (value.type === "select") return fillPicklist(page, value);
        if (value.type === "checkbox") return fillCheckbox(page, value);
        const text = value.key === "phone" ? nationalNumber(value.value) : value.type === "number" ? numberText(value.value, value.label) : value.value;
        return fillTextLike(page, value, text);
      });
      filled.push({ key: value.key, label: value.label, value: written, source: value.source, selector: value.selector, basis: value.basis });
    }
    if (entries.length > 0) filled.push(...(await fillExperienceRow(page, entries)));
    return filled;
  },
  watchSubmit(page: Page, onSubmit: () => void) {
    const context = page.context();
    let seen = false;
    const onRequest = (request: Request) => {
      if (seen || request.method() !== "POST" || !APPLY_POST.test(request.url())) return;
      seen = true;
      onSubmit();
    };
    context.on("request", onRequest);
    return () => context.off("request", onRequest);
  },
  confirmation(page: Page) {
    return successShown(page);
  },
  submit: submitZoho,
};
