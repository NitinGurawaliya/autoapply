import { z } from "zod";
import type { FormField } from "../adapter";
import type { JobPageState } from "./siteApply";

// Naukri's own Apply, read without a browser (K4, docs/naukri/TDD.md 4.7): what the job page offers, what Naukri's apply
// service answered, and the question its chat drawer asks now. Recon 5 Nov from Naukri's own scripts (the job page's
// chunk app/jd/page-*.js, the drawer's chatbot-workflow-utility/v5 bundle):
//   - the job page: #apply-button (Apply on Naukri), #company-site-button ("Apply on company site"), #already-applied
//     ("Applied"), #already-shared-interest (a walk-in's "I am interested");
//   - Apply posts to /cloudgateway-workflow/workflow-services/apply-workflow/v1/apply and gets
//     { jobs: [{ jobId, status }], chatbotResponse?, applyRedirectUrl? }: a job with status 200 and no chatbotResponse is
//     applied; a chatbotResponse opens the drawer; when the drawer's last answer is saved, the page posts the same apply
//     again with the answers (applyData) and the same reply says applied;
//   - each answer goes to /cloudgateway-chatbot/chatbot-services/botapi/v5/respond, whose reply is the next question;
//   - the drawer (.chatbot_DrawerContentWrapper): bot messages "botMsg", a text box (div.textArea, contenteditable), radio
//     buttons (.ssrc__radio / label.ssrc__label), checkboxes (.mcc__checkbox / label.mcc__label), chips
//     (.chatbot_Chip, one click sends), a date of birth (.dob__input day / month / year), suggestors, and Save (.sendMsg).
// Pure: the window side is sites/naukriApply.ts. Checked by scripts/naukri-adapter-test.ts.

export const APPLY_CALL = /\/cloudgateway-workflow\/workflow-services\/apply-workflow\/v\d+\/apply(\?|$)/;
export const RESPOND_CALL = /\/cloudgateway-chatbot\/chatbot-services\/botapi\/v\d+\/respond(\?|$)/;

/** What a Naukri job page offers before anything is pressed. */
export type { JobPageState } from "./siteApply";

export type JobPageSignals = { apply: boolean; companySite: boolean; applied: boolean; interest: boolean; text: string; signedOut?: boolean };

// 2 Dec: Naukri's own closed page says "Job you are looking for is expired" (BMW Techworks, read as "no Apply button").
const EXPIRED = /(job|this job)( you are looking for| you're looking for)? (is )?(no longer (available|active|accepting)|has expired|expired)|no longer accepting applications|job not found|this job has been removed/i;

export function jobPageState(signals: JobPageSignals): JobPageState {
  if (signals.applied) return "already_applied";
  if (EXPIRED.test(signals.text.slice(0, 6000))) return "expired";
  if (signals.companySite && !signals.apply) return "company_site";
  if (signals.apply) return "apply";
  if (signals.interest) return "interest_only";
  return "unknown";
}

const applyReplySchema = z
  .object({
    jobs: z.array(z.object({ jobId: z.union([z.string(), z.number()]).transform(String).optional(), status: z.number().nullable().optional() }).passthrough()).nullable().optional(),
    chatbotResponse: z.unknown().optional(),
    applyRedirectUrl: z.string().nullable().optional(),
    applyStatus: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .passthrough();

/**
 * The shape of an answer we could not read, for the next fix: key names and value types only, never a value (25 Nov:
 * an apply after the drawer's questions answered in a shape nobody had recorded). "object{jobs:array[object{jobId,status}]}".
 */
export function shapeOf(value: unknown, depth = 0): string {
  if (Array.isArray(value)) return depth > 2 ? "array" : `array[${value.length ? shapeOf(value[0], depth + 1) : ""}]`;
  if (value === null) return "null";
  if (typeof value !== "object") return typeof value;
  const keys = Object.keys(value as Record<string, unknown>).slice(0, 12);
  if (depth > 1) return `object{${keys.join(",")}}`;
  return `object{${keys.map((key) => (["object"].includes(typeof (value as Record<string, unknown>)[key]) && (value as Record<string, unknown>)[key] !== null ? `${key}:${shapeOf((value as Record<string, unknown>)[key], depth + 1)}` : key)).join(",")}}`;
}

/** Naukri's apply service answered: sent, the drawer opened, the company's site, or nothing that says either. */
export type ApplyReply =
  | { kind: "sent"; evidence: string }
  | { kind: "questions" }
  | { kind: "company_site"; url: string | null }
  /** Naukri says this account had already applied (409001): nothing new was recorded. */
  | { kind: "already_applied" }
  | { kind: "refused"; detail: string }
  | { kind: "unclear"; detail: string };

// Naukri's per-job apply codes in `applyStatus` (14 Dec, the direct-call spike, docs/naukri/TDD.md 13.18): 409001 is
// "already applied" (the owner's already-applied job). 200 and 202 are taken as applied: the job page's own fallback
// page says `multiApplyResp={"<id>":202}` after an apply.
const APPLIED_CODES = new Set([200, 202]);
const ALREADY_APPLIED_CODE = 409001;

/** A redirect to Naukri's own pages (its /myapply/saveApply confirmation), not to a company's site. */
/** Whether a link is on Naukri itself (any page), relative links included. */
export function naukriHost(url: string) {
  try {
    return /(^|\.)naukri\.com$/i.test(new URL(url, "https://www.naukri.com").hostname);
  } catch {
    return false;
  }
}

export function naukriOwnPage(url: string) {
  try {
    const parsed = new URL(url, "https://www.naukri.com");
    return /(^|\.)naukri\.com$/i.test(parsed.hostname) && /^\/(myapply|showAcp|mnjuser)\b/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function readApplyReply(httpStatus: number, body: unknown, jobId: string): ApplyReply {
  if (httpStatus === 406) return { kind: "refused", detail: "Naukri asked for a reCAPTCHA (406)" };
  if (httpStatus === 403) return { kind: "refused", detail: "Naukri refused the apply (403)" };
  if (httpStatus < 200 || httpStatus >= 300) return { kind: "unclear", detail: `Naukri's apply service answered ${httpStatus}` };
  const parsed = applyReplySchema.safeParse(body);
  if (!parsed.success) return { kind: "unclear", detail: `Naukri's apply answer was not in the expected shape (${shapeOf(body).slice(0, 160)})` };
  const reply = parsed.data;
  if (reply.chatbotResponse) return { kind: "questions" };
  // The shape of the reply with no drawer (14 Dec): { applyStatus: { <jobId>: code }, applyRedirectUrl: <Naukri's own
  // saveApply page> }. Read before the redirect, which here is Naukri's confirmation page, not a company's site.
  const status = reply.applyStatus && typeof reply.applyStatus === "object" ? (reply.applyStatus as Record<string, unknown>)[jobId] : undefined;
  if (typeof status === "number") {
    if (APPLIED_CODES.has(status)) return { kind: "sent", evidence: `Naukri's apply service answered ${status} for job ${jobId}` };
    if (status === ALREADY_APPLIED_CODE) return { kind: "already_applied" };
  }
  if (reply.applyRedirectUrl && naukriOwnPage(reply.applyRedirectUrl) && status === undefined && !reply.jobs?.length) {
    return { kind: "unclear", detail: "Naukri's apply answer pointed to its own page without saying whether it applied" };
  }
  const mine = reply.jobs?.find((job) => job.jobId === jobId);
  if (mine?.status === 200) return { kind: "sent", evidence: `Naukri's apply service answered 200 for job ${jobId}` };
  // The answer to this job's own apply request, naming one job without its id: that job is this one.
  const only = reply.jobs?.length === 1 && reply.jobs[0].jobId === undefined ? reply.jobs[0] : null;
  if (only?.status === 200) return { kind: "sent", evidence: "Naukri's apply service answered 200 for the one job in its answer" };
  // Naukri's own page (14 Dec: its questionnaire page, after the chat) is not the company's site: no verdict.
  if (reply.applyRedirectUrl && naukriHost(reply.applyRedirectUrl)) return { kind: "unclear", detail: "Naukri sent the apply on to its own page without saying whether it applied" };
  if (reply.applyRedirectUrl) return { kind: "company_site", url: reply.applyRedirectUrl };
  if (mine) return { kind: "unclear", detail: `Naukri's apply service answered ${mine.status ?? "no status"} for this job` };
  return { kind: "unclear", detail: `Naukri's apply answer did not name this job (${shapeOf(body).slice(0, 160)})` };
}

/** What the drawer shows now, read off the page (naukriApply.ts drawerSnapshot). */
export type DrawerSnapshot = {
  open: boolean;
  /** Bot messages after the user's last answer, oldest first. */
  botTexts: string[];
  /** How many messages the drawer holds in all, to tell a new question from the one already answered. */
  messages: number;
  radios: string[];
  checkboxes: string[];
  chips: string[];
  /** The chips are a multi-select (each click adds one; Save sends them). */
  multiChips: boolean;
  textBox: boolean;
  /** The text box's own input type when it is an <input> (number, password); a contenteditable box is "text". */
  inputType: string;
  dob: boolean;
  calendar: boolean;
  suggestor: boolean;
};

export type DrawerControl = "text" | "number" | "radio" | "checkbox" | "chips" | "multi_chips" | "dob" | "suggest" | "calendar";
export type DrawerQuestion = { field: FormField; control: DrawerControl; skip: string | null };

const clean = (text: string) => text.replace(/\s+/g, " ").trim();
const SKIP = /^skip( this( question)?)?$/i;
// Greetings and asides the bot sends before the question itself.
// 2 Dec: "Nice!" came before "When did you start your job ...?" and was asked as the question.
const ASIDE = /^(hi|hello|hey)\b|^thank you|^thanks\b|^great\b|^(nice|awesome|perfect|cool|okay|ok|got it|noted|alright|wonderful)[\s!.,]*$|^kindly answer|^please answer (the|a few)|recruiter('s)? questions?/i;

/**
 * The question on screen as a field for the answering chain (resolveForm): its wording, its kind and options, and whether
 * it may be skipped. Null when the drawer shows no question (closed, or waiting for the bot).
 */
export function questionOf(snapshot: DrawerSnapshot, step: number): DrawerQuestion | null {
  if (!snapshot.open) return null;
  const texts = snapshot.botTexts.map(clean).filter(Boolean);
  if (texts.length === 0) return null;
  // Only thanks or greetings since the last answer (the drawer closing after the last one): no question.
  const asked = [...texts].reverse().find((text) => !ASIDE.test(text) || /\?$/.test(text));
  if (!asked) return null;
  // A hint after the question ("Please tell me the month and year. For example July 2018.") goes with it.
  const at = texts.lastIndexOf(asked);
  const lastQuestion = texts.slice(0, at).findLastIndex((text) => /\?$/.test(text) && !ASIDE.test(text));
  const label = (/\?$/.test(asked) || lastQuestion < 0 ? asked : texts.slice(lastQuestion, at + 1).join(" ")).slice(0, 500);
  const selector = `naukri-chat-${step}`;
  const choices = (options: string[]) => options.map(clean).filter((option) => option && !SKIP.test(option));
  const skipOf = (options: string[]) => options.map(clean).find((option) => SKIP.test(option)) ?? null;

  if (snapshot.radios.length > 0) {
    const options = choices(snapshot.radios);
    const skip = skipOf(snapshot.radios);
    return { field: { selector, label, type: "select", required: !skip, options }, control: "radio", skip };
  }
  if (snapshot.checkboxes.length > 0) {
    const options = choices(snapshot.checkboxes);
    const skip = skipOf(snapshot.checkboxes);
    return { field: { selector, label, type: "checkbox-group", required: !skip, options }, control: "checkbox", skip };
  }
  if (snapshot.chips.length > 0) {
    const options = choices(snapshot.chips);
    const skip = skipOf(snapshot.chips);
    // Chips beside a text box are suggestions: the box is the answer, a chip only a shortcut (and Skip).
    if (snapshot.textBox && !snapshot.multiChips) {
      const number = snapshot.inputType === "number";
      return { field: { selector, label, type: number ? "number" : "text", required: !skip }, control: number ? "number" : "text", skip };
    }
    if (options.length > 0) {
      const multi = snapshot.multiChips;
      return { field: { selector, label, type: multi ? "checkbox-group" : "select", required: !skip, options }, control: multi ? "multi_chips" : "chips", skip };
    }
    if (skip && !snapshot.textBox) return { field: { selector, label, type: "text", required: false }, control: "text", skip };
  }
  const skip = skipOf(snapshot.chips);
  if (snapshot.dob) return { field: { selector, label, type: "date", required: !skip }, control: "dob", skip };
  if (snapshot.calendar) return { field: { selector, label, type: "date", required: !skip }, control: "calendar", skip };
  if (snapshot.suggestor) return { field: { selector, label, type: "combobox", required: !skip }, control: "suggest", skip };
  if (snapshot.textBox) {
    const number = snapshot.inputType === "number";
    return { field: { selector, label, type: number ? "number" : "text", required: !skip }, control: number ? "number" : "text", skip };
  }
  return null;
}

// ---- The chat bot's own JSON, read without the drawer (the direct path, docs/naukri/TDD.md 13.19) ----------------------
// From Naukri's chat bundle (vendors~nkchatbotdesktop, read 14 Dec): a bot reply is { speechResponse: string[] or
// [{ type: "text", response }], options: [{ id, label | text | value, type }], input: { type } | null, constraints,
// isEditable, dataCommitted }, and the conversation's last reply carries otherParms.applyData, which the page sends back
// with the apply. An answer goes back as { text: [...], id: [...] }: a chip's id and its value (or its text), "-1" for
// typed text. Only the kinds read here are answered directly; anything else is "unsupported" and the run goes to the
// browser (naukriApply.ts), which knows the drawer's other controls.

export type ReplyOption = { id: string; label: string; value: string };
/** How an answer is written for the bot: as given, a date as its own picker sends it, or a comma list split. */
export type ReplyFormat = "plain" | "dob" | "month_year" | "date" | "year" | "split";
export type ReplyQuestion =
  | { kind: "question"; question: DrawerQuestion; options: ReplyOption[]; format: ReplyFormat }
  /** The conversation is over: Naukri's data for the apply that follows (null: none came; the page then re-posts the apply as it was). */
  | { kind: "done"; applyData: unknown | null }
  | { kind: "unsupported"; detail: string };

// Every kind the chat bundle draws (vendors~nkchatbotdesktop, its own tables, 14 Dec): options "pb" and "card_pb" (one
// choice), "multiselect" (several), "upload" (a file); inputs text, number, numberwithdecimal (drawn as number),
// single_select_button and single_select_search (the options, one), multiselect_checkbox (the options, several; also a
// text input over "multiselect" options), dd_suggestor(_multi) (typed, Naukri's suggestions only a help; several are
// comma-split, each id "-1"), dob (sent "DD/MM/YYYY"), month_year_start/end ("Mar 2024", September "Sept"),
// date_start/end ("15 Mar 2024"), year ("2024"), date_range and file (the page's).
const SINGLE_OPTIONS = new Set(["pb", "card_pb", "single_select_button", "single_select", "single_select_search", "radio", "radio_button", "button", "chip", "chips", "text", ""]);
const MULTI_OPTIONS = new Set(["multiselect", "multi_select", "multiselect_checkbox", "checkbox", "checkboxes", "multi_checkbox"]);
const TEXT_INPUTS = new Set(["text", "textarea", "number", "numberwithdecimal", "email", "tel", ""]);
const SINGLE_INPUTS = new Set(["single_select_button", "single_select_search", "single_select"]);
const MULTI_INPUTS = new Set(["multiselect_checkbox", "multiselect", "multi_select"]);
const CALENDAR_INPUTS: Record<string, ReplyFormat> = { month_year_start: "month_year", month_year_end: "month_year", date_start: "date", date_end: "date", year: "year" };

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const str = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");

function speechTexts(speech: unknown): string[] {
  if (!Array.isArray(speech)) return typeof speech === "string" ? [speech] : [];
  return speech.flatMap((item) => {
    if (typeof item === "string") return [item];
    const entry = record(item);
    if (!entry || (entry.type !== undefined && entry.type !== "text")) return [];
    return Array.isArray(entry.response) ? entry.response.map(str) : [str(entry.response)];
  }).map(clean).filter(Boolean);
}

/** The conversation's data for the apply, wherever this reply carries it (top level, or the bot item's). */
export function applyDataOf(reply: unknown): unknown | null {
  const top = record(reply);
  const other = record(top?.otherParms) ?? record(record(top?.botItem)?.otherParms);
  return other && other.applyData !== undefined && other.applyData !== null ? other.applyData : null;
}

/**
 * The question in a bot reply (the apply's chatbotResponse, or a respond reply), as a field for resolveForm, with the
 * options' ids for the answer and how the answer is written. "done" when the reply ends the conversation; "unsupported"
 * for the kinds only the page answers (a file, a date range, anything not in the bundle's tables).
 */
export function questionOfReply(reply: unknown, step: number): ReplyQuestion {
  const body = record(reply);
  if (!body) return { kind: "unsupported", detail: `the bot's reply was ${shapeOf(reply).slice(0, 80)}` };
  const applyData = applyDataOf(body);
  const texts = speechTexts(body.speechResponse);
  const rawOptions = Array.isArray(body.options) ? body.options.map(record).filter((o): o is Record<string, unknown> => o !== null) : [];
  const input = record(body.input);
  const inputType = str(input?.type).toLowerCase();
  const asked = [...texts].reverse().find((text) => !ASIDE.test(text) || /\?$/.test(text));
  if (rawOptions.length === 0 && !input) {
    if (applyData !== null || !asked) return { kind: "done", applyData };
    return { kind: "unsupported", detail: "the bot asked something with no options and no box" };
  }
  if (!asked) return { kind: "unsupported", detail: "the bot's reply had controls but no question" };
  const at = texts.lastIndexOf(asked);
  const lastQuestion = texts.slice(0, at).findLastIndex((text) => /\?$/.test(text) && !ASIDE.test(text));
  const label = (/\?$/.test(asked) || lastQuestion < 0 ? asked : texts.slice(lastQuestion, at + 1).join(" ")).slice(0, 500);
  const selector = `naukri-chat-${step}`;

  const options: ReplyOption[] = rawOptions.map((option) => {
    const text = clean(str(option.label) || str(option.text) || str(option.chipText) || str(option.name) || str(option.value));
    return { id: str(option.id) || "-1", label: text, value: clean(str(option.value) || str(option.chipValue)) || text };
  }).filter((option) => option.label);
  const optionKinds = new Set(rawOptions.map((option) => str(option.type).toLowerCase()));
  const skip = options.find((option) => SKIP.test(option.label))?.label ?? null;
  const choices = options.filter((option) => !SKIP.test(option.label));
  const ask = (field: Omit<FormField, "selector" | "label" | "required">, control: DrawerControl, format: ReplyFormat): ReplyQuestion => ({
    kind: "question",
    question: { field: { selector, label, required: !skip, ...field }, control, skip },
    options,
    format,
  });
  const single = () => (choices.length > 0 ? ask({ type: "select", options: choices.map((option) => option.label) }, "chips", "plain") : null);
  const multi = () => (choices.length > 0 ? ask({ type: "checkbox-group", options: choices.map((option) => option.label) }, "multi_chips", "plain") : null);
  const none = { kind: "unsupported", detail: "options with nothing to choose" } as const;

  if ([...optionKinds].some((kind) => kind === "upload" || kind === "file")) return { kind: "unsupported", detail: "a file to upload" };
  if (input) {
    if (inputType === "dob") return ask({ type: "date" }, "dob", "dob");
    if (CALENDAR_INPUTS[inputType]) return ask({ type: "date" }, "calendar", CALENDAR_INPUTS[inputType]);
    if (inputType === "dd_suggestor") return ask({ type: "combobox" }, "suggest", "plain");
    if (inputType === "dd_suggestor_multi") return ask({ type: "text" }, "suggest", "split");
    if (MULTI_INPUTS.has(inputType)) return multi() ?? none;
    if (SINGLE_INPUTS.has(inputType)) return single() ?? none;
    if (!TEXT_INPUTS.has(inputType)) return { kind: "unsupported", detail: `a "${inputType}" box` };
    // A text box over "multiselect" options is the bundle's checkbox list; over one-choice chips, the box is the answer
    // and the chips only shortcuts (and Skip), as questionOf reads the drawer.
    if (choices.length > 0 && [...optionKinds].every((kind) => MULTI_OPTIONS.has(kind))) return multi() ?? none;
    if ([...optionKinds].every((kind) => SINGLE_OPTIONS.has(kind) || MULTI_OPTIONS.has(kind))) {
      const number = inputType === "number" || inputType === "numberwithdecimal";
      return ask({ type: number ? "number" : "text" }, number ? "number" : "text", "plain");
    }
    return { kind: "unsupported", detail: `options of kind ${[...optionKinds].join(",").slice(0, 60)}` };
  }
  if ([...optionKinds].every((kind) => SINGLE_OPTIONS.has(kind))) return single() ?? none;
  if ([...optionKinds].every((kind) => MULTI_OPTIONS.has(kind) || SINGLE_OPTIONS.has(kind)) && [...optionKinds].some((kind) => MULTI_OPTIONS.has(kind))) return multi() ?? none;
  return { kind: "unsupported", detail: `options of kind ${[...optionKinds].join(",").slice(0, 60) || "none"}` };
}

// The calendar's month names (the bundle's own table: September is "Sept").
const CALENDAR_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"];

/** A saved date as the bot's pickers send it, or null when the value is not one. */
export function pickerText(value: string, format: "dob" | "month_year" | "date" | "year"): string | null {
  if (format === "year") return value.match(/\b(19|20)\d{2}\b/)?.[0] ?? null;
  if (format === "month_year") {
    const my = monthYear(value);
    return my ? `${CALENDAR_MONTHS[Number(my.slice(0, 2)) - 1]} ${my.slice(3)}` : null;
  }
  const parts = dobParts(value);
  if (!parts) return null;
  return format === "dob" ? `${parts.day}/${parts.month}/${parts.year}` : `${Number(parts.day)} ${CALENDAR_MONTHS[Number(parts.month) - 1]} ${parts.year}`;
}

/**
 * The answer as the bot takes it ({ text, id }): the option's id and value, a date as its picker writes it, a comma list
 * split, or the typed text with id "-1". Null when `value` fits nothing (the runner then asks the user, as the drawer's
 * answer does); null value = the question's Skip.
 */
export function replyInputFor(question: DrawerQuestion, options: ReplyOption[], value: string | null, format: ReplyFormat = "plain"): { text: string[]; id: string[] } | null {
  const byLabel = (label: string) => options.find((option) => option.label === label) ?? null;
  if (value === null) {
    const skip = question.skip ? byLabel(question.skip) : null;
    return skip ? { text: [skip.value], id: [skip.id] } : null;
  }
  if (question.control === "chips") {
    const label = optionFor(question.field.options ?? [], value);
    const option = label ? byLabel(label) : null;
    return option ? { text: [option.value], id: [option.id] } : null;
  }
  if (question.control === "multi_chips") {
    const labels = optionsFor(question.field.options ?? [], value);
    const picked = labels?.map(byLabel).filter((option): option is ReplyOption => option !== null) ?? [];
    return labels && picked.length === labels.length ? { text: picked.map((option) => option.value), id: picked.map((option) => option.id) } : null;
  }
  if (format === "dob" || format === "month_year" || format === "date" || format === "year") {
    const text = pickerText(value, format);
    return text ? { text: [text], id: ["-1"] } : null;
  }
  if (format === "split") {
    const items = value.split(",").map((item) => item.trim()).filter(Boolean);
    return items.length > 0 ? { text: items, id: items.map(() => "-1") } : null;
  }
  return { text: [value], id: ["-1"] };
}

// The employer's questionnaire (14 Dec, live replies): jobs[].questionnaire of { questionId, questionName, questionType,
// isMandatory, answerOption: { <key>: <text> }, prefillData: string[], … }, with userPrefilledData { <questionId>:
// [{ id, value }] } beside it, which Naukri's questionnaire page fills in and sends back as applyData { <jobId>:
// { answers: { <questionId>: value } } }: typed text as a string, a choice as a list of option keys (NopeRi's client,
// the one public one that sends it). A date or a type with no options and no box is the page's.
// Naukri's questionnaire refused a long typed answer (14 Dec) and never states its limit: answers are kept to this,
// and one it still refuses is cut shorter (runner.ts, TOO_LONG_CODE).
export const QUESTIONNAIRE_TEXT_MAX = 100;
export type QuestionnaireQuestion = { id: string; kind: string; field: FormField; options: ReplyOption[]; multi: boolean; prefill: string[] };

export function questionnaireOf(reply: unknown, jobId: string): { kind: "questions"; questions: QuestionnaireQuestion[] } | { kind: "none" } | { kind: "unsupported"; detail: string } {
  const body = record(reply);
  const jobs = Array.isArray(body?.jobs) ? body.jobs.map(record).filter((job): job is Record<string, unknown> => job !== null) : [];
  const job = jobs.find((entry) => str(entry.jobId) === jobId) ?? (jobs.length === 1 ? jobs[0] : null);
  const items = Array.isArray(job?.questionnaire) ? job.questionnaire.map(record).filter((item): item is Record<string, unknown> => item !== null) : [];
  if (items.length === 0) return { kind: "none" };
  const prefilled = record(body?.userPrefilledData);
  const questions: QuestionnaireQuestion[] = [];
  for (const item of items) {
    const id = str(item.questionId);
    const label = clean(str(item.questionName)).slice(0, 500);
    const kind = str(item.questionType).toLowerCase();
    if (!id || !label) return { kind: "unsupported", detail: "a questionnaire item with no id or wording" };
    const answerOption = record(item.answerOption) ?? {};
    const options: ReplyOption[] = Object.entries(answerOption).map(([key, text]) => ({ id: key, label: clean(str(text)), value: key })).filter((option) => option.label);
    const fromNaukri = Array.isArray(prefilled?.[id]) ? (prefilled[id] as unknown[]).map((entry) => str(record(entry)?.value)) : [];
    const prefill = [...(Array.isArray(item.prefillData) ? item.prefillData.map(str) : []), ...fromNaukri].map(clean).filter(Boolean);
    const required = item.isMandatory === true || str(item.isMandatory).toLowerCase() === "true" || str(item.isMandatory) === "1";
    const selector = `naukri-q-${id}`;
    if (/date|calendar/.test(kind)) return { kind: "unsupported", detail: `a "${kind}" question` };
    if (options.length > 0) {
      const multi = /check/.test(kind);
      questions.push({ id, kind, field: { selector, label, type: multi ? "checkbox-group" : "select", required, options: options.map((option) => option.label) }, options, multi, prefill });
    } else if (kind === "" || /text|number|box|area/.test(kind)) {
      questions.push({ id, kind, field: { selector, label, type: /number/.test(kind) ? "number" : "text", required, maxLength: QUESTIONNAIRE_TEXT_MAX }, options, multi: false, prefill });
    } else return { kind: "unsupported", detail: `a "${kind}" question` };
  }
  return { kind: "questions", questions };
}

/** A questionnaire answer as the page sends it: option keys in a list, or the text; null when it names no option. */
export function questionnaireAnswer(question: QuestionnaireQuestion, value: string): string | string[] | null {
  if (question.options.length === 0) return value;
  const labels = question.multi ? optionsFor(question.field.options ?? [], value) : [optionFor(question.field.options ?? [], value)].filter((label): label is string => label !== null);
  if (!labels || labels.length === 0) {
    // Naukri's own prefill names the option by its key.
    const key = question.options.find((option) => option.id === value.trim())?.id;
    return key ? [key] : null;
  }
  const keys = labels.map((label) => question.options.find((option) => option.label === label)?.id).filter((key): key is string => Boolean(key));
  return keys.length === labels.length ? keys : null;
}

/** Naukri's checks of a questionnaire's answers (jobs[].validationError): which question, its code, its message. */
export function validationErrorsOf(reply: unknown): Array<{ field: string; code: number | null; message: string }> {
  const jobs = record(reply)?.jobs;
  if (!Array.isArray(jobs)) return [];
  return jobs.flatMap((job) => {
    const errors = record(job)?.validationError;
    return (Array.isArray(errors) ? errors : errors ? [errors] : []).map(record).filter((error): error is Record<string, unknown> => error !== null).map((error) => ({ field: str(error.field), code: typeof error.customErrorCode === "number" ? error.customErrorCode : null, message: str(error.message).slice(0, 200) }));
  });
}

// Naukri's "The entered length exceeds the max allowed length." (customErrorCode 289, 14 Dec, live).
export const TOO_LONG_CODE = 289;

/** A typed answer cut to at most `max` characters: its first sentence, then whole words. */
export function shortAnswer(value: string, max: number): string {
  const first = clean(value).split(/(?<=[.;!?])\s|\n/)[0] ?? "";
  if (first.length <= max) return first;
  const cut = first.slice(0, max + 1).replace(/\s+\S*$/, "");
  return (cut.length > 0 ? cut : first.slice(0, max)).replace(/[\s,;:-]+$/, "");
}

/** The one option a saved value means, by Naukri's own wording (case and spacing aside); null when none does. */
export function optionFor(options: string[], value: string): string | null {
  const want = clean(value).toLowerCase();
  if (!want) return null;
  return options.find((option) => clean(option).toLowerCase() === want) ?? null;
}

/** A multi-select answer ("Java, React") as the options it names; null when any part names none of them. */
export function optionsFor(options: string[], value: string): string[] | null {
  const parts = value.split(/\s*[,;\n]\s*/).map(clean).filter(Boolean);
  if (parts.length === 0) return null;
  const picked: string[] = [];
  for (const part of parts) {
    const option = optionFor(options, part);
    if (!option) return null;
    if (!picked.includes(option)) picked.push(option);
  }
  return picked;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A month and year as Naukri's MM/YYYY box wants it, from 2024-07-01, 07/2024, 01/07/2024 or July 2024. */
export function monthYear(value: string): string | null {
  const text = value.trim().toLowerCase();
  const iso = text.match(/^(\d{4})-(\d{1,2})(?:-\d{1,2})?/);
  const my = text.match(/^(\d{1,2})[/.-](\d{4})$/);
  const dmy = text.match(/^\d{1,2}[/.-](\d{1,2})[/.-](\d{4})$/);
  const named = text.match(/^([a-z]{3})[a-z]*\.?,?\s+(\d{4})$/);
  const [month, year] = iso ? [Number(iso[2]), iso[1]] : my ? [Number(my[1]), my[2]] : dmy ? [Number(dmy[1]), dmy[2]] : named ? [MONTHS.indexOf(named[1]) + 1, named[2]] : [0, ""];
  if (!year || month < 1 || month > 12) return null;
  return `${String(month).padStart(2, "0")}/${year}`;
}

/** A date of birth as Naukri's three boxes want it (DD, MM, YYYY), from 1990-04-07, 07/04/1990 or 7-4-1990. */
export function dobParts(value: string): { day: string; month: string; year: string } | null {
  const iso = value.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  const dmy = value.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  const [year, month, day] = iso ? [iso[1], iso[2], iso[3]] : dmy ? [dmy[3], dmy[2], dmy[1]] : [];
  if (!year) return null;
  const d = Number(day);
  const m = Number(month);
  if (d < 1 || d > 31 || m < 1 || m > 12) return null;
  return { day: String(d).padStart(2, "0"), month: String(m).padStart(2, "0"), year };
}
