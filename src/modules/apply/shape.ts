/**
 * Does an answer have the shape its question asks for? Checked for every value before it goes on a form
 * (valueResolver.ts push). 17 Dec, Nitin's 858 applications: "Total Work Experience (In Months)" took "1" (a year, so
 * one month) on six Zoho forms; "What is your Notice Period?" took "YES"; "base compensation expectations in USD" took
 * "Hi". A value of the wrong shape is not used: the next source is tried, or the user is asked.
 *   - experience asked in months: a years value is turned into months; asked in "months/years": the unit is written out
 *   - pay asked as an amount: the answer must hold a number
 *   - notice asked as a period or a date: a bare yes or no is not an answer
 * A yes/no question ("The range is 16-20 lakh. Does that work for you?") keeps its yes or no.
 */

const YES_NO_QUESTION =
  /^\s*(are|is|do|does|did|have|has|will|would|can|could|should|were|was|am)\b|\b(does (that|this) work|work for you|are you (ok|okay|fine|comfortable|open|willing)|is (that|this) (ok|okay|acceptable)|acceptable to you)\b/i;
const BARE_YES_NO = /^\s*(yes|no|y|n|true|false)\s*\.?\s*$/i;

export function yesNoQuestion(label: string) {
  return YES_NO_QUESTION.test(label);
}

const EXPERIENCE = /\bexperience|\bexp\b|worked\b/i;
const MONTHS = /\bmonths?\b/i;
const YEARS = /\byears?\b|\byrs?\b/i;
const PAY = /\b(ctc|salary|compensation|pay|package|remuneration|stipend|wage)\b/i;
const NOTICE = /\bnotice\b|\blast working day\b|\b(join|joining|start|begin)\b.*\b(date|when|earliest|soon)\b|\bwhen\b.*\b(join|start|begin)\b|\bavailab(le|ility) to (join|start)\b/i;
const EXPERIENCE_KEYS = new Set(["years_experience"]);
const PAY_KEYS = new Set(["current_ctc", "expected_ctc", "salary_expectation"]);

export type ShapeInput = {
  label: string;
  key: string;
  raw: string;
  /** The field offers fixed options (a select or radio): matching onto them is the options' own check. */
  hasOptions: boolean;
  /** The user's own answer to this very question: kept as they wrote it, never converted. */
  ownAnswer: boolean;
};

/** The value to use, re-shaped where that is arithmetic; null when it does not answer the question asked. */
export function shapeAnswer({ label, key, raw, hasOptions, ownAnswer }: ShapeInput): string | null {
  const text = raw.trim();
  if (hasOptions || yesNoQuestion(label)) return raw;

  if (!ownAnswer && (EXPERIENCE_KEYS.has(key) || EXPERIENCE.test(label)) && MONTHS.test(label)) {
    const years = text.match(/^(\d+(?:\.\d+)?)\s*(years?|yrs?)?$/i);
    if (years) {
      const n = Number(years[1]);
      // "In Months" alone: a number of months. "months/years": the unit written out, so neither is misread.
      if (!YEARS.test(label)) return String(Math.round(n * 12));
      return `${years[1]} ${n === 1 ? "year" : "years"}`;
    }
  }

  // "Negotiable" or "as per industry standards" is an answer to a pay question; "Hi" or "Yes" is not.
  if ((PAY_KEYS.has(key) || PAY.test(label)) && !/\d/.test(text) && !/negotiable|as per|industry|discuss|flexible|open to|not applicable|^n\/?a$/i.test(text)) return null;

  if ((key === "notice_period" || NOTICE.test(label)) && BARE_YES_NO.test(text)) {
    // "If you are serving notice, please mention your last working day": a no means it does not apply.
    if (/^\s*if\b/i.test(label) && /^\s*(no|n|false)\b/i.test(text)) return "Not applicable";
    return null;
  }

  return raw;
}
