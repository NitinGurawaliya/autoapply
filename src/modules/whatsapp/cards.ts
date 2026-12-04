import { z } from "zod";
import type { ListRow, ReplyButton } from "./client";
import { copy } from "./copy";

/**
 * Phase Y, Y3 (docs/whatsapp/TDD.md 4.1 item 5; design/whatsapp.html, "One day's chat"): the job as a WhatsApp message.
 * Pure: a job in, text and buttons out. Layout, from the drawn card:
 *
 *   *Company*
 *   *Role*
 *   Place. 2+ years.
 *   Strong fit.
 *
 *   One line on why it fits.            footer: "1 of 4"      buttons: Apply, Skip, More
 *
 * The match is in words (Strong fit, Good fit, Stretch), never a number. Each button's id carries the job id, so a tap made
 * hours later is still about that job. No emoji. Company, role and the why line are plain text: WhatsApp's `*` `_` `~` in
 * them would turn the layout into bold or strike-through, so they are dropped.
 */

export type CardJob = {
  id: string;
  title: string;
  company: string;
  location: string;
  /** "remote", "hybrid", "onsite" or "" (FeedJob.remoteType). */
  remoteType?: string;
  /** The years the job asks for (FeedJob.requiredYears); null when it says none. */
  requiredYears: number | null;
  tier: "strong" | "good" | "stretch" | null;
  /** The feed's "Why it fits" line. */
  reason: string;
  /** The job's track (FeedJob.track), for the agent's session filter (Y6); absent in older stubs. */
  track?: string | null;
};

export type Card = { text: string; footer?: string; buttons: ReplyButton[] };

/** WhatsApp's `*bold*`, `_italic_`, `~strike~` and backticks out of text we did not write, and one line. */
export function plain(value: string | null | undefined, max = 120) {
  const text = (value ?? "").replace(/[*_~`]/g, "").replace(/\s+/g, " ").trim();
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

const TIER_WORDS = { strong: "Strong fit.", good: "Good fit.", stretch: "Stretch." } as const;

/** What a button id looks like: `apply:<jobId>`, `skip:<jobId>`, `more:<jobId>`. */
export const buttonId = {
  apply: (jobId: string) => `apply:${jobId}`,
  skip: (jobId: string) => `skip:${jobId}`,
  more: (jobId: string) => `more:${jobId}`,
};

export function parseButtonId(payload: string | undefined | null): { action: "apply" | "skip" | "more"; jobId: string } | null {
  const match = /^(apply|skip|more):(.+)$/.exec(payload ?? "");
  return match ? { action: match[1] as "apply" | "skip" | "more", jobId: match[2] } : null;
}

/** The place and the years on one line: "Bengaluru. 2+ years." */
function placeLine(job: CardJob) {
  const place = plain(job.location, 60) || (job.remoteType === "remote" ? "Remote" : "");
  const years = job.requiredYears && job.requiredYears > 0 ? `${Math.round(job.requiredYears)}+ years` : "";
  return [place, years].filter(Boolean).map((part) => `${part.replace(/\.$/, "")}.`).join(" ");
}

/** The card for one job; `position` ("1 of 4") goes in the footer. */
export function jobCard(job: CardJob, position?: { at: number; of: number }): Card {
  const lines = [`*${plain(job.company, 60)}*`, `*${plain(job.title, 90)}*`, placeLine(job), job.tier ? TIER_WORDS[job.tier] : ""].filter(Boolean);
  const why = plain(job.reason, 240);
  // WhatsApp's body limit is 1024 characters; the parts above are bounded, so this only guards the sum.
  const text = `${lines.join("\n")}${why ? `\n\n${why}` : ""}`.slice(0, 1000);
  return {
    text,
    ...(position ? { footer: `${position.at + 1} of ${position.of}` } : {}),
    buttons: [
      { id: buttonId.apply(job.id), title: "Apply" },
      { id: buttonId.skip(job.id), title: "Skip" },
      { id: buttonId.more(job.id), title: "More" },
    ],
  };
}

const TIER_LEAD = { strong: "Strong fit", good: "Good fit", stretch: "Stretch" } as const;

/**
 * Y5: the drop template's three variables (Y1 page, template 2): company, role, and the fit in words with one line why
 * ("Good fit: you run Docker and Kubernetes at work."). Meta refuses a variable with a line break, a tab or four spaces in a
 * row, or an empty one: `plain` makes each one line, and the third always has words. No personal data: the job's words only.
 */
export function dropParams(job: CardJob): [string, string, string] {
  const why = plain(job.reason, 200).replace(/[.!?…]*$/, "");
  const lead = job.tier ? TIER_LEAD[job.tier] : "";
  const fit = lead && why ? `${lead}: ${why}.` : lead ? `${lead}.` : why ? `${why}.` : copy.dropFitFallback();
  return [plain(job.company, 60) || "A company", plain(job.title, 90) || "A role", fit];
}

/** The template's two variables, as text: jobs in today's set, and released and not yet swiped (Y1 page, template 1). */
export const digestParams = (total: number, ready: number): [string, string] => [String(total), String(ready)];

// ---------------------------------------------------------------------------------------------------------------------
// Y4 (TDD 4.1 item 5, 4.4 ask): a question the runner paused on, as a WhatsApp message.

/** One entry of `Application.pendingQuestions` (the runner's PendingQuestion; not imported, modules/apply loads the browser). */
export const pendingQuestionSchema = z.object({
  key: z.string().min(1),
  label: z.string().default(""),
  type: z.string().default("text"),
  options: z.array(z.string()).optional(),
  required: z.boolean().default(true),
});
export type AskQuestion = z.infer<typeof pendingQuestionSchema>;

/** The stored Json read back; entries that do not fit are dropped. */
export function pendingFrom(value: unknown): AskQuestion[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const parsed = pendingQuestionSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

/** The key the runner asks an emailed code under (modules/answers ONE_TIME_CODE_KEY); the employer-account check (Phase V). */
export const CODE_KEY = "security_code";
/**
 * 5 Dec (owner: "the user can do most things via WhatsApp that they can do via the site"): the chat asks every kind of
 * question the app's sheet asks. Dates and times are written (the adapters read a written date, e.g. "15 Nov 2026"); a
 * "select all that apply" is answered with the numbers of the choices; a lone checkbox is Yes or No; the employer-account
 * email check is a Done button. Only a file to upload (a photo, a certificate) cannot be given here, nor in the app's sheet.
 */
const DATE_TYPES = new Set(["date", "datetime", "datetime-local", "month", "week"]);
const MULTI_TYPES = new Set(["checkbox-group", "multiselect", "multi_select", "multi"]);
/** A required cover letter asked as a file: its text is sent as a PDF (modules/apply/letter.ts), so it is written here. */
const LETTER_KEY = "cover_letter";

export const isMulti = (question: Pick<AskQuestion, "type">) => MULTI_TYPES.has(question.type.toLowerCase());

/** The choices the chat offers for a question: its options, or Yes and No for a lone checkbox. */
export function choicesOf(question: AskQuestion): string[] {
  const options = (question.options ?? []).map((option) => option.trim()).filter(Boolean);
  if (options.length === 0 && question.type.toLowerCase() === "checkbox") return ["Yes", "No"];
  return options;
}

/**
 * A typed "select all that apply": every choice it names, by number or words, separated by commas, "and" or new lines;
 * stored one per line (lib/choices.ts, as the app's sheet stores it). Null when one part names no choice.
 */
export function matchChoices(options: string[], reply: string): string[] | null {
  const parts = reply
    .split(/[,;\n]|\band\b|&/i)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const picked: string[] = [];
  for (const part of parts) {
    const option = matchOption(options, part);
    if (!option) return null;
    if (!picked.includes(option)) picked.push(option);
  }
  return picked;
}

/** Ids of the answer buttons and rows: the application and the option's place, never the option's text. */
export const askId = {
  option: (applicationId: string, index: number) => `opt:${applicationId}:${index}`,
  skip: (applicationId: string) => `qskip:${applicationId}`,
  /** The quick reply of the "needs you" template: the tap starts the ask. */
  start: (applicationId: string) => `ask:${applicationId}`,
};

export function parseAskId(payload: string | null | undefined): { type: "option"; applicationId: string; index: number } | { type: "skip" | "start"; applicationId: string } | null {
  const value = payload ?? "";
  const option = /^opt:(.+):(\d{1,2})$/.exec(value);
  if (option) return { type: "option", applicationId: option[1], index: Number(option[2]) };
  const other = /^(qskip|ask):(.+)$/.exec(value);
  if (other) return { type: other[1] === "qskip" ? "skip" : "start", applicationId: other[2] };
  return null;
}

export type QuestionContext = { applicationId: string; company: string; role: string; at: number; of: number; link: string };
export type QuestionMessage =
  | { kind: "buttons"; text: string; buttons: ReplyButton[]; footer?: string }
  | { kind: "list"; text: string; label: string; rows: ListRow[]; footer?: string }
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "app"; text: string };

const BUTTON_TITLE = 20;
const ROW_TITLE = 24;
const ROW_TEXT = ROW_TITLE + 72;

/** Whether the chat can ask this question: everything but a file to upload (a cover letter is written, so it is asked). */
export function askable(question: AskQuestion) {
  return question.type.toLowerCase() !== "file" || question.key === LETTER_KEY;
}

/**
 * The message for one question: reply buttons for 3 or fewer short options, a list for up to 10, text otherwise; the code
 * prompt for an emailed code; "One question needs the app" for a type the chat cannot render. An optional question gets
 * a Skip button or row where there is room, else a line saying *skip* leaves it empty.
 */
export function question(pending: AskQuestion, context: QuestionContext): QuestionMessage {
  if (pending.key === CODE_KEY) return { kind: "code", text: copy.codeAsk(plain(context.company, 60)) };
  if (!askable(pending)) return { kind: "app", text: copy.fileNeeded(plain(context.company, 60), plain(pending.label || "a file", 60)) };

  const head = copy.asks(plain(context.company, 60), plain(context.role, 90));
  // WhatsApp's body is 1024 characters; the label is the form's own words, bounded here.
  const label = plain(pending.label || pending.key, 700);
  const footer = context.of > 1 ? `Question ${context.at + 1} of ${context.of}` : undefined;
  const options = choicesOf(pending);
  const optional = !pending.required;
  const type = pending.type.toLowerCase();

  // Select all that apply: the numbered choices, answered with their numbers.
  if (isMulti(pending) && options.length > 0) {
    const lines = [head, "", label, "", ...options.slice(0, 30).map((option, index) => `${index + 1}. ${plain(option, 80)}`), "", copy.writeNumbers()];
    if (optional) lines.push(copy.optional());
    if (footer) lines.push(`${footer}.`);
    return { kind: "text", text: lines.join("\n").slice(0, 1000) };
  }

  if (options.length > 0 && options.length <= 3 && options.every((option) => option.length <= BUTTON_TITLE) && (!optional || options.length <= 2)) {
    const buttons = options.map((option, index) => ({ id: askId.option(context.applicationId, index), title: option }));
    if (optional) buttons.push({ id: askId.skip(context.applicationId), title: "Skip" });
    return { kind: "buttons", text: `${head}\n\n${label}`, buttons, ...(footer ? { footer } : {}) };
  }
  if (options.length > 0 && options.length <= 10 && options.every((option) => option.length <= ROW_TEXT)) {
    const rows: ListRow[] = options.map((option, index) => ({
      id: askId.option(context.applicationId, index),
      title: option.length <= ROW_TITLE ? option : `${option.slice(0, ROW_TITLE - 1).trimEnd()}…`,
      ...(option.length > ROW_TITLE ? { description: option } : {}),
    }));
    const room = optional && rows.length < 10;
    if (room) rows.push({ id: askId.skip(context.applicationId), title: "Skip" });
    const note = optional && !room ? `\n\n${copy.optional()}` : "";
    return { kind: "list", text: `${head}\n\n${label}${note}`, label: "Choose", rows, ...(footer ? { footer } : {}) };
  }
  const lines = [head, "", label, ""];
  if (options.length > 0) lines.push(options.length <= 20 ? copy.writeOneOf(options.map((option) => plain(option, 60))) : copy.writeAsListed());
  else if (DATE_TYPES.has(type)) lines.push(copy.writeDate());
  else if (type === "time") lines.push(copy.writeTime());
  else lines.push(copy.writeIt());
  if (optional) lines.push(copy.optional());
  if (footer) lines.push(`${footer}.`);
  return { kind: "text", text: lines.join("\n").slice(0, 1000) };
}

const fold = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * A typed reply to a question with options: the option it names (the same words, its number, or the one option it begins),
 * or null when it names none or more than one.
 */
export function matchOption(options: string[], reply: string): string | null {
  const text = fold(reply);
  if (!text) return null;
  const exact = options.find((option) => fold(option) === text);
  if (exact) return exact;
  if (/^\d{1,2}$/.test(text)) {
    const index = Number(text) - 1;
    return index >= 0 && index < options.length ? options[index] : null;
  }
  const begins = options.filter((option) => fold(option).startsWith(text));
  return text.length >= 2 && begins.length === 1 ? begins[0] : null;
}

/**
 * An emailed code as typed: spaces and dashes out; 4 to 10 letters and digits with at least one digit, else null. The TDD
 * said 4-8 digits, but Greenhouse's codes are 8 letters and digits (components/needs-input-dialog.tsx), so letters stay;
 * the one digit keeps a word ("thanks", "where") from passing as a code.
 */
export function readCode(reply: string): string | null {
  const code = reply.replace(/[\s-]+/g, "");
  return /^[A-Za-z0-9]{4,10}$/.test(code) && /\d/.test(code) ? code : null;
}
