// Offline checks for how answers are resolved against a form. npx tsx scripts/resolver-test.ts
import { customQuestionKey } from "../src/modules/answers";
import { resolveValues } from "../src/modules/apply";
import type { FormField } from "../src/modules/apply";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}
const profile = { fullName: "Test User", email: "t@example.com", phone: "123", city: "Mohali", country: "India", linkedin: null, github: null, portfolio: null, yearsExperience: 1, currentTitle: "Dev", currentCompany: "Acme", resumeKey: "resumes/u/resume.pdf" };
const field = (label: string, over: Partial<FormField> = {}): FormField => ({ selector: `[name="${label}"]`, label, type: "textarea", required: true, ...over });
const why = field("What excites you about Fam?");

// Essay questions (T55; 30 Oct no permission question): pending under its own key for the runner to draft; with "No"
// to drafts it is the user's; a "why us" answer is reused for the same company (here the question names it).
const permission = resolveValues([{ field: why, key: "free_text" }], profile, []);
check("an essay question is pending for drafting, no permission question first", permission.pending.length === 1 && permission.pending[0].key === customQuestionKey(why.label), permission.pending[0]?.key);
const asked = resolveValues([{ field: why, key: "free_text" }], profile, [{ key: "accept_ai_essays", answer: "No", source: "user" }]);
check("a free-text question is asked under its own key", asked.pending.length === 1 && asked.pending[0].key === customQuestionKey(why.label) && asked.pending[0].key !== "free_text", asked.pending[0]?.key);

const saved = resolveValues([{ field: why, key: "free_text" }], profile, [{ key: customQuestionKey(why.label), answer: "Because X", source: "user" }], undefined, undefined, { company: "Fam" });
check("its own saved answer is used", saved.values.length === 1 && saved.values[0].value === "Because X" && saved.pending.length === 0);

const otherCompany = field("Why do you want to work at Meesho?");
const shared = resolveValues([{ field: otherCompany, key: "free_text" }], profile, [{ key: "free_text", answer: "Old answer for another company", source: "user" }, { key: customQuestionKey(why.label), answer: "Because X", source: "user" }]);
check("an answer saved for one company's question is never reused for another's", shared.values.length === 0 && shared.pending.length === 1, `${shared.values.length} values`);

const optional = resolveValues([{ field: field("Anything else?", { required: false }), key: "free_text" }], profile, []);
check("an optional free-text question is left blank, not asked", optional.values.length === 0 && optional.pending.length === 0);

const generic = field("Additional information", { required: true });
const reused = resolveValues([{ field: generic, key: "free_text" }], profile, [{ key: "free_text", answer: "A general note", source: "user" }]);
check("the canonical additional-information field still reuses its saved answer", reused.values[0]?.value === "A general note");
const mockField = field("Why do you want this job?", { selector: "#free_text" });
const mockSaved = resolveValues([{ field: mockField, key: "free_text" }], profile, [{ key: "free_text", answer: "From the bank", source: "user" }]);
check("a field whose id is the canonical key keeps using it (the mock form)", mockSaved.values[0]?.value === "From the bank");

// "The country where you currently reside" is about the candidate, not the job: their answer to that wording is reused.
// "The country where the job is located" is about the job, so even the same wording needs the verified memory answer.
const reside = field("Please select the country where you currently reside.", { type: "select", options: ["India", "Singapore", "Other"] });
const resided = resolveValues([{ field: reside, key: null }], profile, [{ key: customQuestionKey(reside.label), answer: "India", source: "user" }], undefined, undefined, { company: "Stripe", country: "OTHER" });
check("the country where you reside reuses your answer to that wording", resided.values[0]?.value === "India" && resided.pending.length === 0, JSON.stringify(resided.pending[0] ?? resided.values[0]));
const jobCountry = field("Are you authorized to work in the country where the job is located?", { type: "select", options: ["Yes", "No"] });
const notReused = resolveValues([{ field: jobCountry, key: null }], profile, [{ key: customQuestionKey(jobCountry.label), answer: "Yes", source: "user" }], undefined, undefined, { company: "Stripe", country: "OTHER" });
check("the country where the job is still needs the verified answer", notReused.values.length === 0 && notReused.pending.length === 1);

const select = field("Notice Period", { type: "select", options: ["Immediate", "7 - 15 days", "30 days"] });
const fit = resolveValues([{ field: select, key: "notice_period" }], profile, [{ key: "notice_period", answer: "7", source: "user" }]);
check("a plain number picks the option range that holds it", fit.values[0]?.value === "7 - 15 days", fit.values[0]?.value);

const radio = field("Ready to relocate?", { type: "radio", options: ["Yes", "No", "Already in Bangalore"] });
const miss = resolveValues([{ field: radio, key: "willing_to_relocate" }], profile, [{ key: "willing_to_relocate", answer: "Maybe", source: "user" }]);
check("an answer that is not one of the form's options is asked again with those options", miss.values.length === 0 && miss.pending[0]?.options?.length === 3);

const cover = resolveValues([{ field: field("Cover letter"), key: "cover_letter" }], profile, [{ key: "cover_letter", answer: "My letter", source: "user" }]);
check("a saved cover letter is still reused", cover.values[0]?.value === "My letter");

const location = resolveValues([{ field: field("Current location", { type: "location", required: false }), key: "city" }], profile, []);
check("the required flag travels with the value", location.values[0]?.required === false && location.values[0]?.value === "Mohali");

// 31 Oct, Logos / IFT: a USD pay question the mapper filed as salary_expectation. The user's own answer to it counts;
// the lakh figure saved for India never becomes dollars.
const usd = field("What are your pay expectations? (please provide a gross, annual amount in USD).", { type: "text" });
const indiaProfile = { ...profile, country: "India" };
const ownUsd = resolveValues([{ field: usd, key: "salary_expectation" }], indiaProfile, [{ key: customQuestionKey(usd.label), answer: "80000", source: "user" }, { key: "salary_expectation", answer: "12", source: "user" }]);
check("a foreign-currency pay question takes the user's own answer to it", ownUsd.values[0]?.value === "80000" && ownUsd.pending.length === 0, JSON.stringify(ownUsd.values[0]?.value));
const lakhOnly = resolveValues([{ field: usd, key: "salary_expectation" }], indiaProfile, [{ key: "salary_expectation", answer: "12", source: "user" }]);
check("a lakh figure is never used for a USD question", lakhOnly.values.length === 0 && lakhOnly.pending.length === 1);


// Answer shapes (shape.ts; 17 Dec, Nitin's applications): months for a months question, a number for a pay amount, a
// period for a notice question; a yes/no question keeps its yes or no; the user's own answer is never converted.
const one = (label: string, key: string, answers: Array<{ key: string; answer: string; source: string }>, over: Partial<FormField> = {}) =>
  resolveValues([{ field: field(label, { type: "text", ...over }), key }], profile, answers);
check("experience in months from 1 year is 12", one("Total Work Experience (In Months)", "years_experience", []).values[0]?.value === "12");
check("experience in months/years spells the unit", one("Fresher or Experienced, If Experienced how many months/years?", "years_experience", []).values[0]?.value === "1 year");
check("experience in years stays 1", one("Total experience in years", "years_experience", []).values[0]?.value === "1");
const ownMonths = "Total Relevant Experience (In Months)";
check("the user's own months answer is kept", one(ownMonths, "years_experience", [{ key: customQuestionKey(ownMonths), answer: "18", source: "user" }]).values[0]?.value === "18");
const usdAsk = "What are your base compensation expectations in USD?";
const hi = one(usdAsk, "salary_expectation", [{ key: customQuestionKey(usdAsk), answer: "Hi", source: "user" }]);
check("a pay amount answered 'Hi' is not sent; it is asked", hi.values.length === 0 && hi.pending.length === 1, JSON.stringify(hi.values));
check("a pay answer 'Negotiable' is kept", one(usdAsk, "salary_expectation", [{ key: customQuestionKey(usdAsk), answer: "Negotiable", source: "user" }]).values[0]?.value === "Negotiable");
const range = "The compensation for this role is: INR 16 lakhs to 20 lakhs. Does that work for you?";
check("a yes/no pay question keeps its Yes", one(range, "salary_expectation", [{ key: customQuestionKey(range), answer: "Yes", source: "user" }]).values[0]?.value === "Yes");
const np = "What is your Notice Period? (preferably - immediate joiners)";
const yes = one(np, "notice_period", [{ key: "notice_period", answer: "YES", source: "user" }]);
check("'What is your notice period?' never takes YES", yes.values.length === 0, JSON.stringify(yes.values));
check("a real notice period is kept", one(np, "notice_period", [{ key: "notice_period", answer: "Immediately", source: "user" }]).values[0]?.value === "Immediately");
const serving = "Are you currently serving your notice period?";
check("'Are you serving notice?' keeps its No", one(serving, "notice_period", [{ key: customQuestionKey(serving), answer: "No", source: "user" }]).values[0]?.value === "No");
const lwd = "If you are serving notice, please mention official last working day.";
check("'If serving notice, last working day' answered no is Not applicable", one(lwd, "notice_period", [{ key: customQuestionKey(lwd), answer: "no", source: "user" }]).values[0]?.value === "Not applicable");

console.log(failed === 0 ? "PASS resolver" : `FAIL resolver (${failed})`);
process.exit(failed === 0 ? 0 : 1);
