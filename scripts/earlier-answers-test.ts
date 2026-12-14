// Backend check: a rerun reuses only this application's own worked-out answers (resolveForm.ts earlierAnswersOf), keeps
// their source and basis, and the user's own answer still comes first (valueResolver reads the bank before them).
import { earlierAnswersOf } from "../src/modules/apply/resolveForm";
import { resolveValues } from "../src/modules/apply/valueResolver";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` (${detail})`}`);
  if (!ok) failed += 1;
};

const fields = [
  { key: "q_1", label: "Rate your Python (1-5)", value: "4", source: "guessed", selector: "naukri-q-1", basis: "5 years of Python on the resume" },
  { key: "q_2", label: "Worked on LLM apps?", value: "Yes", source: "derived", selector: "naukri-q-2", basis: "the resume's RAG project" },
  { key: "q_3", label: "Cover note", value: "Dear team", source: "ai_draft", selector: "naukri-q-3" },
  { key: "notice_period", label: "Notice period", value: "30 days", source: "user", selector: "naukri-q-4" },
  { key: "q_5", label: "Relocate?", value: "Yes", source: "default", selector: "naukri-q-5" },
  { label: "", value: "x", source: "guessed" },
  "junk",
];
const earlier = earlierAnswersOf(fields);
check("only guessed, derived and matched are reused", [...earlier.keys()].join("|") === "Rate your Python (1-5)|Worked on LLM apps?", [...earlier.keys()].join("|"));
check("source and basis kept", earlier.get("Rate your Python (1-5)")?.source === "guessed" && earlier.get("Rate your Python (1-5)")?.basis === "5 years of Python on the resume");
check("nothing from a row with no fields", earlierAnswersOf(null).size === 0 && earlierAnswersOf({}).size === 0);

const field = (label: string) => ({ selector: label, label, type: "text", required: true });
const mapped = [{ field: field("Rate your Python (1-5)"), key: null }, { field: field("Worked on LLM apps?"), key: null }];
const profile = { fullName: "Test", email: "t@example.com", phone: null, city: null, country: "India", linkedinUrl: null, githubUrl: null, portfolioUrl: null, yearsExperience: 5, currentTitle: null, currentCompany: null, skills: [], experience: [], education: [] } as unknown as Parameters<typeof resolveValues>[1];
const reused = resolveValues(mapped, profile, [], earlier, undefined, { company: "X", country: "India" });
const python = reused.values.find((value) => value.label === "Rate your Python (1-5)");
check("a reused guess is filled as a guess, not as the user's answer", python?.value === "4" && python?.source === "guessed", JSON.stringify(python));
check("a reused derived answer stays derived", reused.values.find((value) => value.label === "Worked on LLM apps?")?.source === "derived");
check("nothing left to ask", reused.pending.length === 0, JSON.stringify(reused.pending));

console.log(failed === 0 ? "PASS earlier-answers-test" : `FAIL earlier-answers-test (${failed})`);
process.exit(failed === 0 ? 0 : 1);
