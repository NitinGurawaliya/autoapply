import { joinChoices, splitChoices } from "@/lib/choices";
import { customQuestionKey, detectConcept, fitsKey, getAnswerKey, matchKeyBySynonym, RISKY } from "@/modules/answers";
import { loadRules } from "@/modules/governance";
import { ACKNOWLEDGEMENT_KEY, ACKNOWLEDGEMENT_QUESTION, acknowledgementValue, certifiesFact } from "./acknowledgement";
import { abroadAnswer } from "./abroad";
import type { FormField, PendingQuestion, ResolvedValue } from "./adapter";
import { BEST_PROJECT_KEY, essayKind } from "./essay";
import { selfIdList } from "./guess";
import { shapeAnswer } from "./shape";
import { historyValue } from "./history";
import type { MemoryAnswer } from "./recall";
import { outsideHome, SPONSORSHIP_ABROAD_KEY, SPONSORSHIP_ABROAD_OPTIONS, sponsorshipAbroadQuestion, standingSponsorship } from "./sponsorship";

type AnswerRow = { key: string; answer: string; source: string; context?: unknown };

type ProfileFacts = {
  fullName: string;
  email: string;
  phone: string | null;
  city: string | null;
  country: string | null;
  linkedin: string | null;
  github: string | null;
  portfolio: string | null;
  yearsExperience: number | null;
  currentTitle: string | null;
  currentCompany: string | null;
  resumeKey: string;
  /** The resume's roles, degrees and skills, for the work-history, education and skills sections (history.ts). */
  experience?: unknown;
  education?: unknown;
  skills?: unknown;
};

function profileValue(profile: ProfileFacts, key: string) {
  const [first = "", ...rest] = profile.fullName.trim().split(/\s+/);
  const values: Record<string, string | null> = {
    first_name: first || null,
    last_name: rest.join(" ") || null,
    full_name: profile.fullName,
    email: profile.email,
    phone: profile.phone,
    city: profile.city,
    country: profile.country,
    linkedin: profile.linkedin,
    github: profile.github,
    portfolio: profile.portfolio,
    years_experience: profile.yearsExperience == null ? null : String(profile.yearsExperience),
    current_title: profile.currentTitle,
    current_company: profile.currentCompany,
    resume: profile.resumeKey.split("/").pop() ?? "resume.pdf",
  };
  const value = values[key];
  return value && value.trim() ? value : null;
}

const LINK_KEYS = new Set(["linkedin", "github", "portfolio"]);
/** "https://x.dev", "www.x.dev", "linkedin.com/in/x", "github.com/x": an address, not a word or a sentence. */
export function looksLikeLink(value: string) {
  const text = value.trim();
  return !/\s/.test(text) && /^(https?:\/\/|www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?$/i.test(text);
}

// Keka's gender list says "Don't want to disclose" (T96).
const DECLINE = /decline|don.?t (wish|want) to|do not (wish|want) to|prefer not|not (to )?(say|disclose|answer|self.?identify)|choose not/i;

/** "years" and "year", "LPA" and "lpa" are the same unit. */
function unit(text: string | undefined) {
  return (text ?? "").trim().toLowerCase().replace(/s$/, "");
}

/**
 * "1" against ["0-2", "3-5", "10+"] → "0-2"; "12 LPA" against ["5-10 LPA", "10-15 LPA"] → "10-15 LPA". Only when
 * the value is a number, its unit is the options' unit (a bare number also fits ranges in years), and exactly one
 * range holds it: arithmetic, not a judgement, so no model is needed.
 */
export function numericRange(value: string, options: string[]) {
  const parsed = value.trim().match(/^(\d+(?:\.\d+)?)\s*([a-z%]+)?$/i);
  if (!parsed) return null;
  const n = Number(parsed[1]);
  const valueUnit = unit(parsed[2]);
  const sameUnit = (optionUnit: string | undefined) => unit(optionUnit) === valueUnit || (!valueUnit && unit(optionUnit) === "year");
  const hits = options.filter((option) => {
    const between = option.match(/^\s*(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)\s*([a-z%]+)?\s*$/i);
    if (between) return sameUnit(between[3]) && n >= Number(between[1]) && n <= Number(between[2]);
    const plus = option.match(/^\s*(\d+(?:\.\d+)?)\s*\+\s*([a-z%]+)?\s*$/i);
    return plus ? sameUnit(plus[2]) && n >= Number(plus[1]) : false;
  });
  return hits.length === 1 ? hits[0] : null;
}

/**
 * Pay bands in rupees ("5,00,000 to 8,00,000 INR") for a pay answer in lakh ("6", "6 LPA") or rupees ("600000"): the
 * one band holding it. A bare number under 1000 is lakh, as Indian forms and onboarding state pay. On a shared edge
 * ("8" against "5-8 lakh" and "8-11 lakh") the band that starts there. Only when every option with a number is such a
 * band: 17 Nov, NielsenIQ, a current CTC of 6 went to "8,00,000 to 11,00,000 INR" through a model's reuse.
 */
export function rupeeBand(value: string, options: string[]) {
  const amount = (text: string) => Number(text.replace(/,/g, ""));
  const parsed = value
    .trim()
    .toLowerCase()
    .match(/^(?:₹|inr|rs\.?)?\s*(\d[\d,]*(?:\.\d+)?)\s*(lpa|lakhs?|lacs?|l|inr|rupees)?$/);
  if (!parsed) return null;
  let rupees = amount(parsed[1]);
  if ((parsed[2] && parsed[2].startsWith("l")) || (!parsed[2] && rupees < 1000)) rupees *= 100_000;
  const CUR = String.raw`(?:₹|inr|rs\.?)?\s*`;
  const band = new RegExp(String.raw`^\s*${CUR}(\d[\d,]*)\s*(?:-|–|to)\s*${CUR}(\d[\d,]*)\s*(?:inr|rupees|₹)?\s*$`, "i");
  const numbered = options.filter((option) => /\d/.test(option));
  const bands = numbered.map((option) => {
    const m = option.match(band);
    return m ? { option, low: amount(m[1]), high: amount(m[2]) } : null;
  });
  if (bands.length < 2 || bands.some((item) => item === null) || Math.max(...bands.map((item) => item!.high)) < 100_000) return null;
  const hits = bands.filter((item) => item!.low <= rupees && rupees <= item!.high);
  const pick = hits.length === 2 ? hits.find((item) => item!.low === rupees) : hits.length === 1 ? hits[0] : undefined;
  return pick ? pick.option : null;
}

// Currencies a pay question can name. INR covers how Indian forms state pay (LPA, lakh, CTC).
const CURRENCIES: Array<[string, RegExp]> = [
  ["EUR", /\b(eur|euros?)\b|€/i],
  ["USD", /\b(usd|dollars?)\b|\$/i],
  ["GBP", /\b(gbp|pounds?)\b|£/i],
  ["INR", /\b(inr|rupees?|lpa|lakhs?|lacs?|crores?)\b|\d\s*(lpa|lakhs?|lacs?|cr)\b|₹/i],
];
export function currencyOf(text: string) {
  const hits = CURRENCIES.filter(([, pattern]) => pattern.test(text));
  return hits.length === 1 ? hits[0][0] : null;
}
const homeCurrency = (country: string | null | undefined) => (/india/i.test(country ?? "") ? "INR" : /united states|^usa?$/i.test(country ?? "") ? "USD" : null);

/** Number inputs refuse anything else: "30 days" → "30"; "Immediate" or "2-3 years" do not fit. */
function fitNumber(value: string) {
  return value.trim().match(/^[^\d-]*(-?\d+(?:\.\d+)?)\D*$/)?.[1] ?? null;
}

/**
 * A pay number box in rupees ("Current CTC (INR)", Bosch on SmartRecruiters, 17 Nov) takes rupees: "6" or "6 LPA" (lakh,
 * as onboarding states pay) becomes 600000; "600000" or "6,00,000" stays. A box that asks in lakh or LPA is left as is.
 */
export function rupeesFor(label: string, raw: string, assume: string | null = null) {
  // A pay question that names no currency is in the candidate's own (23 Nov, Fractal on Workday: "What is your current
  // annual salary?" took "6" from a 6 lakh answer).
  if (detectConcept(label) !== "compensation" || (currencyOf(label) ?? assume) !== "INR" || /\b(lpa|lakhs?|lacs?|crores?)\b/i.test(label) || MONTHLY.test(label)) return null;
  const parsed = raw
    .trim()
    .toLowerCase()
    .match(/^(?:₹|inr|rs\.?)?\s*(\d[\d,]*(?:\.\d+)?)\s*(lpa|lakhs?|lacs?|l|inr|rupees)?$/);
  if (!parsed) return null;
  const amount = Number(parsed[1].replace(/,/g, ""));
  const lakh = parsed[2] ? parsed[2].startsWith("l") : amount < 1000;
  return String(Math.round(lakh ? amount * 100_000 : amount));
}

const MONTHLY = /\b(month(ly)?|per month|p\.?\s?m\.?)\b/i;
const YEARLY_PAY_KEYS = new Set(["current_ctc", "expected_ctc", "salary_expectation"]);

/**
 * A number box for pay: rupees where the box asks for rupees (rupeesFor); otherwise the bare number, but never from an
 * answer in lakh ("46lpa" is not 46 of anything else) and never a yearly answer for a monthly question. 17 Nov,
 * Miratech: "What are your financial expectations (monthly gross...)" took 46 from a saved "46lpa".
 */
export function payNumber(label: string, raw: string, key: string, assume: string | null = null) {
  const rupees = rupeesFor(label, raw, assume);
  if (rupees) return rupees;
  if (/\d\s*(lpa|lakhs?|lacs?|l|cr|crores?)\b/i.test(raw)) return null;
  if (detectConcept(label) === "compensation" && MONTHLY.test(label) && YEARLY_PAY_KEYS.has(key)) return null;
  return fitNumber(raw);
}

/** Map a value onto the form's own options. Null means the value does not fit, so the user must answer. */
// Forms mix plain and non-breaking spaces in the same option text, so compare with all whitespace collapsed.
function norm(text: string) {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function fitOption(value: string, options: string[] | undefined, eeo: boolean) {
  if (!options || options.length === 0) return value;
  const target = norm(value);
  const exact = options.find((option) => norm(option) === target);
  if (exact) return exact;
  if (eeo) return options.find((option) => DECLINE.test(option)) ?? null;
  const range = numericRange(value, options) ?? rupeeBand(value, options);
  if (range) return range;
  // A number is never the start of a longer number: a current CTC of "6" (lakh) took "60,00,000 to 70,00,000 INR"
  // as its option (17 Nov, NielsenIQ on SmartRecruiters). It goes to the option mapper instead.
  const starts = options.filter((option) => norm(option).startsWith(target) && !(/\d$/.test(target) && /^[\d.,]/.test(norm(option).slice(target.length))));
  return starts.length === 1 ? starts[0] : null;
}

/** A "select all that apply" answer: every choice must be one of the form's options, else the user is asked. */
function fitChoices(value: string, options: string[] | undefined, eeo: boolean) {
  const choices = splitChoices(value);
  if (choices.length <= 1) return fitOption(value, options, eeo);
  const fitted = choices.map((choice) => fitOption(choice, options, eeo));
  return fitted.every((choice): choice is string => choice != null) ? joinChoices([...new Set(fitted)]) : null;
}

/** An answer we had for a field but could not place on its options (the runner may re-word it, optionMap.ts). */
export type UnfitAnswer = { label: string; answer: string; options: string[]; key: string; sensitive: boolean };

/** Lookup key for a re-worded answer: the same answer on the same question. */
export const optionKey = (label: string, answer: string) => `${label}\u0000${answer}`;

const EEO_KEYS = new Set(["gender", "race", "ethnicity", "veteran_status", "disability", "pronouns"]);

/** Sensitive and EEO answers may only be re-worded, never changed into a different fact (optionMap.ts). */
function sensitiveOrEeo(key: string, label: string) {
  return loadRules().sensitive_keys_never_ai.includes(key) || EEO_KEYS.has(key) || detectConcept(label) !== null;
}

/** Words that make a question depend on the job it appears on. "We / our / us" only in lower case ("US" is a country). */
function refersToTheJob(label: string) {
  // "The country where you will be working" points at the job; "the country where you currently reside" does not.
  return (
    /\b(this|the) (job|role|position|opportunity|company|team|location)\b|country (where|in which) (you (will|would) (be )?work|you'll (be )?work)|you are applying|you('| a)re applying|\bthe office\b/i.test(label) ||
    /\b(we|our|us)\b/.test(label)
  );
}

export function resolveValues(
  mapped: Array<{ field: FormField; key: string | null }>,
  profile: ProfileFacts,
  answers: AnswerRow[],
  /** Answers recalled from the user's other questions and verified for this job (recall.ts), by field label. */
  memory?: Map<string, MemoryAnswer>,
  /** A known answer re-worded onto this form's own option (optionMap.ts), by optionKey(label, answer). */
  optionMatches?: Map<string, string>,
  /** The job being applied to: a "why this company" answer is only reused for the same company; its country decides
   * whether the standing sponsorship answer applies (sponsorship.ts). */
  job?: { company: string; country?: string },
  /** Best guesses for questions nothing else answers (guess.ts), by field label: used instead of asking. */
  guesses?: Map<string, MemoryAnswer>,
) {
  const rules = loadRules();
  const bank = new Map(answers.map((row) => [row.key, row]));
  const values: ResolvedValue[] = [];
  const pending: PendingQuestion[] = [];
  // Answers we had but could not place on the form's options; the runner may map them (optionMap.ts) and resolve again.
  const unfit: UnfitAnswer[] = [];

  for (const item of mapped) {
    const { field } = item;
    // The canonical free-text key is for "additional information / anything else". A question the mapper only guessed
    // is free text ("Why do you want this job?") is about one company: never share one saved answer across companies.
    // It is asked and saved under the question's own key, like any other question the canonical keys do not cover.
    const canonicalFreeText = field.selector === "#free_text" || matchKeyBySynonym(field.label) === "free_text" || field.hintKey === "free_text";
    const key = item.key === "free_text" && !canonicalFreeText ? null : item.key;
    const questionKey = customQuestionKey(field.label);
    const ask = (askKey: string) => {
      if (!field.required) return;
      // Guess and send (4 Nov, owner): the best guess goes in instead of stopping the application to ask.
      const guess = guesses?.get(field.label);
      if (guess && push(askKey, guess.answer, "guessed")) {
        values[values.length - 1].basis = guess.basis;
        return;
      }
      const options = field.type === "checkbox" ? ["Yes", "No"] : field.options;
      pending.push({ key: askKey, label: field.label, type: field.type, options, required: true });
    };
    // Pay asked in a currency other than the candidate's own ("salary expectation in EUR per year"): only an answer
    // given to this very question, or one that states that currency, is used. "46lpa" or a bare "8" (lakh) is never
    // turned into euros: the user is asked (18 Oct: "46lpa" was about to become EUR 46).
    const askedCurrency = detectConcept(field.label) === "compensation" ? currencyOf(field.label) : null;
    const foreignCurrency = askedCurrency && askedCurrency !== homeCurrency(profile.country) ? askedCurrency : null;
    // "Given to this very question" is the answer saved under the question's own key, whatever key the value is filed
    // under: a USD pay question the mapper filed as salary_expectation threw the user's own "80000" away, asked again
    // and failed the run (31 Oct, Logos / IFT).
    const ownPay = bank.get(questionKey)?.answer;
    const push = (valueKey: string, rawIn: string, source: string, eeo = false) => {
      // Months for a months question, a number for a pay amount, a period for a notice question (shape.ts).
      const shaped = field.type === "file" || field.type === "checkbox" ? rawIn : shapeAnswer({ label: field.label, key: valueKey, raw: rawIn, hasOptions: !!field.options?.length, ownAnswer: rawIn === bank.get(questionKey)?.answer });
      if (shaped == null) return false;
      const raw = shaped;
      if (foreignCurrency && valueKey !== questionKey && raw !== ownPay && currencyOf(raw) !== foreignCurrency) return false;
      // A single box takes a yes or a no, nothing else: "Citizen (India)" reused onto a declaration box left it
      // unticked while it counted as filled (17 Nov, NielsenIQ).
      if (field.type === "checkbox" && !/^(yes|no|true|false|y|n|1|0|checked|unchecked|agree|i agree|accept|accepted)$/i.test(raw.trim())) return false;
      let value =
        field.type === "file" ? raw : field.type === "number" ? payNumber(field.label, raw, valueKey, homeCurrency(profile.country)) : !field.options?.length && field.type !== "checkbox" && rupeesFor(field.label, raw, homeCurrency(profile.country)) ? rupeesFor(field.label, raw, homeCurrency(profile.country)) : field.type === "checkbox-group" ? fitChoices(raw, field.options, eeo) : fitOption(raw, field.options, eeo);
      let reworded = false;
      if (value == null && field.options?.length) {
        const mapped = optionMatches?.get(optionKey(field.label, raw));
        if (mapped && field.options.includes(mapped)) {
          value = mapped;
          reworded = true;
        } else if (!unfit.some((item) => item.label === field.label && item.answer === raw)) {
          unfit.push({ label: field.label, answer: raw, options: field.options, key: valueKey, sensitive: sensitiveOrEeo(valueKey, field.label) });
        }
      }
      if (value == null) return false;
      if (reworded) {
        values.push({ key: valueKey, label: field.label, value, source, selector: field.selector, type: field.type, required: field.required, basis: `your answer "${raw.slice(0, 60)}", as this form's option` });
        return true;
      }
      values.push({
        key: valueKey,
        label: field.label,
        value,
        source,
        selector: field.selector,
        type: field.type,
        required: field.required,
        fileName: valueKey === "resume" ? raw : undefined,
      });
      return true;
    };

    // Work history and education sections (company, title, dates, school, degree, discipline): from the resume,
    // by the field's id, before any saved answer or key (history.ts). What the resume does not state goes on. The
    // user's own answer to this very question comes first: a resume subject the board's list lacks ("Computer Science
    // and Engineering" for Greenhouse's Discipline) was asked, answered and then used again, 7 times (2 Nov, Nexla).
    const history = historyValue(field.selector, profile);
    const ownHistory = history ? bank.get(questionKey) : undefined;
    if ((ownHistory?.source === "user" || ownHistory?.source === "guessed") && push(questionKey, ownHistory.answer, ownHistory.source)) continue;
    if (history && push(key ?? questionKey, history.value, history.source ?? "resume")) {
      values[values.length - 1].basis = history.basis;
      continue;
    }

    // A question about a particular country, company or place ("authorized to work in the country where this job is
    // located", "worked at MongoDB", "our London office") may only reuse an answer verified to be about the same one
    // (recall.ts checks the job each answer was given for). Neither a global saved answer nor the same wording given
    // for another job is enough, so for these only the verified memory answer counts; otherwise the user is asked.
    const kind = detectConcept(field.label);
    if (kind && RISKY[kind].parameter) {
      // The same wording is the same question only when it names its own subject ("employed by any government entity",
      // "worked at MongoDB"); one that points at the job ("this role", "our office", "the country where the job is
      // located") means something different for every job, so even the exact wording needs the verified memory answer.
      // A box certifying a fact takes the user's own answer to its exact wording even when it mentions "the company":
      // nothing else may tick it (17 Nov, NielsenIQ asked its citizenship declaration again after it was answered).
      const exact = !refersToTheJob(field.label) || certifiesFact(field) ? bank.get(questionKey) : undefined;
      if (exact && exact.source === "user" && push(key ?? questionKey, exact.answer, exact.source)) continue;
      const verified = certifiesFact(field) ? undefined : memory?.get(field.label);
      if (verified && push(key ?? questionKey, verified.answer, verified.source ?? "matched")) {
        values[values.length - 1].basis = verified.basis;
        continue;
      }
      // Relocating or working on site abroad, work authorization abroad, citizenship lists: from the user's standing
      // answers, each asked once (abroad.ts).
      const abroad = abroadAnswer({ kind, label: field.label, options: field.options, required: field.required, profile, jobCountry: job?.country, bank: (k) => bank.get(k) });
      if (abroad && "ask" in abroad) {
        if (!pending.some((q) => q.key === abroad.ask.key)) pending.push(abroad.ask);
        continue;
      }
      if (abroad && push(key ?? questionKey, abroad.answer, abroad.source)) {
        values[values.length - 1].basis = abroad.basis;
        continue;
      }
      // Sponsorship for a job outside the candidate's home country: their one answer for everywhere abroad, asked
      // once (sponsorship.ts). "It depends on the country" keeps the per-country question.
      if (kind === "needs_sponsorship" && outsideHome(profile.country, job?.country)) {
        const standing = bank.get(SPONSORSHIP_ABROAD_KEY);
        const value = standingSponsorship(standing?.answer);
        if (standing && value && push(key ?? questionKey, value, standing.source)) {
          values[values.length - 1].basis = `your answer: you ${value === "Yes" ? "need" : "do not need"} visa sponsorship outside ${profile.country}`;
          continue;
        }
        if (!standing) {
          if (field.required && !pending.some((q) => q.key === SPONSORSHIP_ABROAD_KEY)) {
            pending.push({ key: SPONSORSHIP_ABROAD_KEY, label: sponsorshipAbroadQuestion(profile.country ?? "your country"), type: "select", options: SPONSORSHIP_ABROAD_OPTIONS, required: true });
          }
          continue;
        }
      }
      ask(questionKey);
      continue;
    }

    // Essay questions (essay.ts). "Why this role / why us" is about one company, so neither a global free-text answer
    // nor the same wording answered for another company counts: only an answer given for this company, or a draft
    // written for this application. Other essays may reuse the user's answer to the same wording or the saved "best
    // project". Without those the runner drafts it (30 Oct, owner: no permission question first); a user who said No
    // to drafts (`accept_ai_essays`) answers it themselves.
    const essay = essayKind(field.label, field.type);
    if (essay) {
      // A field whose id IS the canonical free-text key (our mock form) keeps its saved answer when there is one.
      const canonical = canonicalFreeText && key === "free_text" ? bank.get("free_text") : undefined;
      if (canonical && push("free_text", canonical.answer, canonical.source)) continue;
      const exact = bank.get(questionKey);
      // "Why us" reuses the same wording only for the same company: the answer was given for it, or the question names it.
      const sameCompany =
        !!exact &&
        !!job?.company &&
        ((exact.context as { company?: string } | null | undefined)?.company?.toLowerCase() === job.company.toLowerCase() ||
          ` ${field.label.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `.includes(` ${job.company.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `));
      if (exact && (essay !== "motivation" || sameCompany) && push(questionKey, exact.answer, exact.source)) continue;
      const saved = essay === "best_project" ? bank.get(BEST_PROJECT_KEY) : undefined;
      if (saved && push(BEST_PROJECT_KEY, saved.answer, saved.source)) {
        values[values.length - 1].basis = "your saved best-project answer";
        continue;
      }
      const draft = memory?.get(field.label);
      if (draft && (draft.source === "ai_draft" || essay !== "motivation") && push(draft.key || questionKey, draft.answer, draft.source ?? "matched")) {
        values[values.length - 1].basis = draft.basis;
        continue;
      }
      // Pending here means drafted by the runner (resolveForm), unless the user said No to drafts, then it is theirs.
      ask(questionKey);
      continue;
    }

    // The user's answer to this exact question beats anything inferred from a canonical key.
    const own = bank.get(questionKey);
    if (own && push(key ?? questionKey, own.answer, own.source)) continue;

    // The same fact, saved under another wording, verified to apply to this job.
    const recalled = certifiesFact(field) ? undefined : memory?.get(field.label);
    if (recalled && push(key ?? questionKey, recalled.answer, recalled.source ?? "matched")) {
      values[values.length - 1].basis = recalled.basis;
      continue;
    }

    // Privacy notices, "my answers are true" and arbitration acknowledgements: ticked with the user's standing
    // permission, asked once for that permission when it is missing, asked one by one if they said no.
    const ack = acknowledgementValue(field);
    if (ack) {
      const standing = bank.get(ACKNOWLEDGEMENT_KEY);
      // An answer to this exact question that did not tick it (above) beats the standing permission: ask again.
      if (!own && standing && /^yes$/i.test(standing.answer.trim()) && push(ACKNOWLEDGEMENT_KEY, ack, standing.source)) continue;
      if (!standing) {
        if (!pending.some((q) => q.key === ACKNOWLEDGEMENT_KEY)) {
          pending.push({ key: ACKNOWLEDGEMENT_KEY, label: ACKNOWLEDGEMENT_QUESTION, type: "select", options: ["Yes", "No"], required: true });
        }
        continue;
      }
      ask(questionKey);
      continue;
    }

    if (!key) {
      // A self-ID list under a label that never names it ("All applicants are invited to complete this section":
      // Male / Female / ...) takes the EEO default like a labelled Gender question (17 Nov, NielsenIQ).
      if (selfIdList(field.options) && push(questionKey, rules.eeo_default, "default", true)) continue;
      ask(questionKey);
      continue;
    }
    const def = getAnswerKey(key);
    const eeo = def?.policy === "default_only" && def.default === rules.eeo_default;
    // Facts the profile holds (city, phone, links...) come from the profile the user confirmed, not from an older saved
    // answer: a "City = Greater Delhi Area" saved on 8 Oct had kept beating the profile's Bangalore (10 Oct dry run).
    // The user's own answer to this very question beats the profile: it was asked because the profile value did not fit
    // the form (16 Oct, ElevenLabs "Location" wants a country; "India" was answered and then ignored for the city).
    // A link field takes a link only: a "Yes" saved under `portfolio` from another board's question filled two Keka
    // "Portfolio Link" boxes with "Yes" (1 Nov). An answer that is not one is passed over, as if it were not there.
    // Any standard key takes only a value of its shape (answers/shape.ts): a work-status sentence saved under `country`
    // on 30 Oct was typed into every "Country" box and stopped the application (4 Nov); now it is passed over too.
    const fits = (value: string | null | undefined) => !!value && (!LINK_KEYS.has(key) || looksLikeLink(value)) && fitsKey(key, value);
    const answeredHere = questionKey !== key ? bank.get(questionKey) : undefined;
    if (answeredHere?.source === "user" && fits(answeredHere.answer) && push(key, answeredHere.answer, "user")) continue;
    let fromProfileFirst = def?.policy === "deterministic" ? profileValue(profile, key) : null;
    // A location search box finds "Bengaluru, India" by city or by country; the city alone fails on country-only lists.
    if (fromProfileFirst && key === "city" && field.type === "combobox" && profile.country && !fromProfileFirst.includes(",")) fromProfileFirst = `${fromProfileFirst}, ${profile.country}`;
    if (fits(fromProfileFirst) && push(key, fromProfileFirst!, "resume")) continue;
    const saved = bank.get(key);
    if (saved && fits(saved.answer)) {
      if (push(key, saved.answer, saved.source, eeo)) continue;
      ask(questionKey);
      continue;
    }
    const fromProfile = profileValue(profile, key);
    if (fits(fromProfile)) {
      if (push(key, fromProfile!, "resume")) continue;
      ask(questionKey);
      continue;
    }
    if (def?.default) {
      if (push(key, def.default, "default", eeo)) continue;
      ask(questionKey);
      continue;
    }
    if (def?.policy === "default_only") {
      if (push(key, rules.eeo_default, "default", true)) continue;
      ask(questionKey);
      continue;
    }
    ask(key);
  }

  return { values, pending, unfit };
}
