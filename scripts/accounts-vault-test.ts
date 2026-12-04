// Phase V, V1/V4 (docs/accounts/TASKS.md): the vault, the password the agent makes, and Workday's URL and message
// reading. Offline, no database. npx tsx scripts/accounts-vault-test.ts
import { randomBytes } from "node:crypto";
process.env.ACCOUNTS_KEY = randomBytes(32).toString("base64");
import { decrypt, encrypt, generatePassword, passwordFitsRule, vaultReady } from "../src/modules/accounts/vault";
import { employerAccountsAllowed, EMPLOYER_ACCOUNTS_KEY } from "../src/modules/accounts/permission";
import { getAnswerKey } from "../src/modules/answers";
import { readAccountMessage, workdayDate, workdayFormUrl, workdayTenant } from "../src/modules/apply/adapters/workday";
import { degreeEntry, degreeLevel, fieldOf, workdayHistory } from "../src/modules/apply/adapters/workdayHistory";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}

check("vault is ready with a 32-byte key", vaultReady());
const sealed = encrypt("Ab3$secret-value");
check("round trip", decrypt(sealed) === "Ab3$secret-value");
check("sealed text does not contain the plain text", !sealed.includes("secret-value"));
check("two seals of one value differ (fresh IV)", encrypt("same") !== encrypt("same"));
const tampered = sealed.slice(0, -4) + (sealed.endsWith("A") ? "BBBB" : "AAAA");
check("a tampered seal is refused", (() => { try { decrypt(tampered); return false; } catch { return true; } })());
const goodKey = process.env.ACCOUNTS_KEY;
process.env.ACCOUNTS_KEY = randomBytes(32).toString("base64");
check("another key cannot open it", (() => { try { decrypt(sealed); return false; } catch { return true; } })());
process.env.ACCOUNTS_KEY = "short";
check("a short key is refused", !vaultReady());
process.env.ACCOUNTS_KEY = goodKey;

const made = Array.from({ length: 200 }, () => generatePassword());
check("every made password is 16 long and fits the rule", made.every((p) => p.length === 16 && passwordFitsRule(p)), made.find((p) => !passwordFitsRule(p)));
check("Workday's rule (upper, lower, digit, symbol, 8+)", made.every((p) => /[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p) && /[^A-Za-z0-9]/.test(p)));
check("no quotes, spaces or backslashes", made.every((p) => !/["'`\s\\]/.test(p)));
check("passwords differ", new Set(made).size === made.length);
check("rule refuses a short one", !passwordFitsRule("Ab3$xyz"));
check("rule refuses one without a symbol", !passwordFitsRule("Abcdefgh1234"));

check("form url: posting + /apply/applyManually", workdayFormUrl("https://cotality.wd115.myworkdayjobs.com/Global/job/Bengaluru/Sr-Professional_REQ19385?source=x") === "https://cotality.wd115.myworkdayjobs.com/Global/job/Bengaluru/Sr-Professional_REQ19385/apply/applyManually");
check("form url: an apply path is not doubled", workdayFormUrl("https://otis.wd504.myworkdayjobs.com/REC/job/X/Y_1/apply") === "https://otis.wd504.myworkdayjobs.com/REC/job/X/Y_1/apply/applyManually");
check("tenant is the host's first label", workdayTenant("https://BristolMyersSquibb.wd5.myworkdayjobs.com/BMS/job/x") === "bristolmyerssquibb");

check("message: verify", readAccountMessage("We've sent you an email. Please verify your account before signing in.") === "verify");
check("message: exists", readAccountMessage("An account with this email already exists.") === "exists");
check("message: password rule", readAccountMessage("Password does not meet the requirements") === "refused");
check("message: wrong sign-in", readAccountMessage("Wrong email address or password. Try again.") === "refused");
check("message: the form label Verify New Password is not a verify message", readAccountMessage("Create Account Email Address* Password* Verify New Password*") !== "verify");
check("date: a bare year", JSON.stringify(workdayDate("2026")) === JSON.stringify({ year: "2026" }));
check("date: month name", workdayDate("June 2026")?.month === "06");
check("date: iso day", workdayDate("2026-06-30")?.day === "30");
check("date: mm/yyyy", workdayDate("6/2026")?.month === "06");
check("date: words refused", workdayDate("Immediately") === null);
check("permission: Yes, No and unanswered", employerAccountsAllowed("Yes") === true && employerAccountsAllowed("no") === false && employerAccountsAllowed(null) === null && employerAccountsAllowed(" ") === null);
check("permission: a known answer key, so the needs-you card can save it", Boolean(getAnswerKey(EMPLOYER_ACCOUNTS_KEY)));
// Work history for My Experience (workdayHistory.ts): the profile JSON as the resume parse saves it.
const history = workdayHistory({
  experience: [
    { title: "Intern", company: "A", start: "May 2025", end: "Dec 2025", summary: "x" },
    { title: "Engineer", company: "B", start: "May 2026", end: "Present", summary: null },
    { title: "Trainee", company: "C", start: "Jan 2026", end: "Apr 2026" },
    { title: "", company: "" },
    "not an entry",
  ],
  education: [{ school: "S", degree: "Bachelor of Technology in Computer Science and Engineering", year: "2026" }, { school: "T", degree: "B.Tech in ECE", year: "Aug 2021 – June 2025" }],
});
check("history: jobs newest first, the current one first, empties dropped", history.jobs.map((job) => job.company).join() === "B,C,A");
check("history: Present is a current job with no end", history.jobs[0].current && history.jobs[0].to === "" && history.jobs[2].to === "Dec 2025");
check("history: a year alone is when the degree ends; a span is both", history.schools[0].to === "2026" && history.schools[0].from === "" && history.schools[1].from === "Aug 2021" && history.schools[1].to === "June 2025");
check("history: field of study from the degree", history.schools[0].field === "Computer Science and Engineering");
check("history: capped", workdayHistory({ experience: Array.from({ length: 9 }, (_, at) => ({ title: `T${at}`, company: "C" })), education: null }, 5).jobs.length === 5);
check("history: no JSON, no entries", workdayHistory({ experience: null, education: "x" }).jobs.length === 0);
check("degree level", degreeLevel("B.Tech in ECE") === "Bachelor" && degreeLevel("MBA") === "Master" && degreeLevel("Ph.D. Physics") === "Doctorate" && fieldOf("B.Sc (Physics)") === "Physics");
check("degree entry: long form takes the short entry", degreeEntry(["Other", "B.Sc", "B.E./B.Tech", "M.Sc"], "Bachelor of Technology in Computer Science and Engineering") === "B.E./B.Tech");
check("degree entry: short form takes the long entry", degreeEntry(["Bachelor of Science", "Bachelor of Technology"], "B.Tech in Electronics & Computer Engineering") === "Bachelor of Technology");
check("degree entry: none", degreeEntry(["Bachelor's Degree", "Master's Degree"], "B.Tech in ECE") === undefined && degreeEntry(["B.Sc"], "B.Tech") === undefined);
check("message: none", readAccountMessage("  ") === null);
check("message: other words kept", JSON.stringify(readAccountMessage("Service unavailable")) === JSON.stringify({ error: "Service unavailable" }));

console.log(failed === 0 ? "PASS accounts-vault" : `FAIL accounts-vault (${failed})`);
process.exit(failed === 0 ? 0 : 1);
