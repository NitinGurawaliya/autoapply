import type { FormField } from "../adapter";
import { optionFor, optionsFor } from "./naukriChat";

/**
 * Hirist's screening questions as its own screening widget reads and sends them (docs/hirist/TDD.md 13.2: chunk
 * `2958.be9bb87cf94cc407.js`, `ScreeningJobSeeker`, read 14 Dec): `GET assessmentapi /v1/questionnaire` answers
 * `{ data: [{ id, sections: [{ questions: [{ id, question, type, mandatory, answerOptions, identifier }] }] }] }`, and the
 * answers go back to `POST /v1/questionResponse` as the widget's controls write them. Pure; checked by
 * scripts/hirist-direct-smoke.ts.
 */

/** The widget's question types (its `ed` table): 1 Multi, 2 Single, 3 Yes/No, 4 Short, 5 Long, 7 Numeric. */
const FIELD_TYPE: Record<number, string> = { 1: "checkbox-group", 2: "select", 3: "select", 4: "text", 5: "textarea", 7: "number" };
/** The profile fields the widget names (`identifier`), as our answer keys: pay and notice come from the standing answers. */
const HINTS: Record<string, string> = { current_salary: "current_ctc", expected_salary: "expected_ctc", notice_period: "notice_period" };
// The widget's own Yes/No: "Yes" is 0, "No" is 1.
const YES_NO = ["Yes", "No"];

export type ScreeningQuestion = { id: string | number; type: number; identifier: string; field: FormField; options: string[] };
export type Screening = { kind: "none" } | { kind: "questions"; questionnaireId: string | number; questions: ScreeningQuestion[] } | { kind: "unsupported"; detail: string };
export type ScreeningAnswer = number | number[] | string;

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const clean = (text: string) => text.replace(/\s+/g, " ").trim();
const idOf = (value: unknown): string | number | null => (typeof value === "number" || (typeof value === "string" && value.trim()) ? value : null);

/** The questionnaire of a reply: none (no screening, the page applies), its questions, or a kind only the page handles. */
export function screeningOf(reply: unknown): Screening {
  const data = record(reply)?.data;
  const first = Array.isArray(data) ? record(data[0]) : null;
  const sections = Array.isArray(first?.sections) ? first.sections : [];
  const raw = Array.isArray(record(sections[0])?.questions) ? (record(sections[0])!.questions as unknown[]) : [];
  if (!first || raw.length === 0) return { kind: "none" };
  const questionnaireId = idOf(first.id ?? first._id);
  if (questionnaireId === null) return { kind: "unsupported", detail: "a questionnaire with no id" };
  const questions: ScreeningQuestion[] = [];
  for (const item of raw.map(record)) {
    const id = idOf(item?.id ?? item?._id);
    const label = clean(typeof item?.question === "string" ? item.question : "").slice(0, 500);
    const type = Number(item?.type);
    if (!item || id === null || !label) return { kind: "unsupported", detail: "a question with no id or wording" };
    if (!FIELD_TYPE[type]) return { kind: "unsupported", detail: `a type ${Number.isFinite(type) ? type : "unknown"} question` };
    const listed = Array.isArray(item.answerOptions) ? item.answerOptions.map((option) => (typeof option === "string" || typeof option === "number" ? clean(String(option)) : "")).filter(Boolean) : [];
    const options = type === 3 ? YES_NO : type === 1 || type === 2 ? listed : [];
    if ((type === 1 || type === 2) && options.length === 0) return { kind: "unsupported", detail: `a type ${type} question with no options` };
    const identifier = typeof item.identifier === "string" ? item.identifier : "";
    const field: FormField = { selector: `hirist-q-${id}`, label, type: FIELD_TYPE[type], required: item.mandatory !== false, ...(options.length > 0 ? { options } : {}), ...(HINTS[identifier] ? { hintKey: HINTS[identifier] } : {}) };
    questions.push({ id, type, identifier, field, options });
  }
  return { kind: "questions", questionnaireId, questions };
}

/** A pay figure as the widget's salary box takes it: lakhs, two decimals at most, up to 9999.99. Null when it names none. */
export function lakhs(value: string): number | null {
  const text = value.toLowerCase().replace(/,/g, "");
  const match = text.match(/\d+(?:\.\d+)?/);
  if (!match) return null;
  let amount = Number(match[0]);
  if (/crore|\bcr\b/.test(text)) amount *= 100;
  else if (!/lpa|lakh|lac|\bl\b/.test(text) && amount >= 1000) amount /= 100_000;
  amount = Math.round(amount * 100) / 100;
  return amount > 0 && amount <= 9999.99 ? amount : null;
}

/** One answer as the widget's control writes it; null when the saved value fits no option (nothing is sent then). */
export function answerOf(question: ScreeningQuestion, value: string): ScreeningAnswer | null {
  const text = clean(value);
  if (!text) return null;
  switch (question.type) {
    case 1: {
      const picked = optionsFor(question.options, text);
      return picked ? picked.map((label) => question.options.indexOf(label)) : null;
    }
    case 2: {
      const label = optionFor(question.options, text);
      return label === null ? null : question.options.indexOf(label);
    }
    case 3:
      if (/^(yes|y|true)$/i.test(text)) return 0;
      if (/^(no|n|false)$/i.test(text)) return 1;
      return null;
    case 7: {
      if (question.identifier === "current_salary" || question.identifier === "expected_salary") return lakhs(text);
      const match = text.replace(/,/g, "").match(/\d+(?:\.\d+)?/);
      return match ? Number(match[0]) : null;
    }
    default:
      return text;
  }
}

/** The text an answer shows as, for the application's fields (an option's own words, never an index). */
export function answerText(question: ScreeningQuestion, answer: ScreeningAnswer): string {
  if (Array.isArray(answer)) return answer.map((at) => question.options[at] ?? String(at)).join(", ");
  if (typeof answer === "number" && (question.type === 2 || question.type === 3)) return question.options[answer] ?? String(answer);
  return String(answer);
}

/**
 * The widget's `POST /questionResponse` body (its `W()`), with `profileUpdateCheckbox: 0`: the agent never writes the
 * user's Hirist profile (with 1 the page would).
 */
export function responseBody(questionnaireId: string | number, seekerId: string | number, jobId: string, answers: Array<{ id: string | number; answer: ScreeningAnswer }>, now = new Date()) {
  return {
    questionnaireId,
    seeker: seekerId,
    assessedOn: now.toISOString(),
    associationPublished: /^\d+$/.test(jobId) ? Number(jobId) : jobId,
    invocation: 1,
    version: 1,
    sections: [{ id: 0, questions: answers }],
    profileUpdateCheckbox: 0,
  };
}
