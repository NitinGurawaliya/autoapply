// Workday dropdown faults of 7 Dec, on a page built like Workday's (no network): A, a prompt box that already holds
// the answer as a chosen item, its input hidden (Genpact: the click waited 30 s and failed the run); B, an optional
// dropdown whose list never opens (Morningstar's "gender identity"), which must be left empty while the page goes on.
//   npx tsx scripts/workday-dropdown-test.ts
import { chromium } from "playwright";
import { declineOption, promptHolds, workdayAdapter } from "../src/modules/apply/adapters/workday";
import type { ResolvedValue } from "../src/modules/apply/adapter";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}

const PAGE = `<!doctype html><body><div data-automation-id="applyFlowMyInfoPage">
  <div data-automation-id="formField-source" data-swipe-field="0"><label>How Did You Hear About Us?*</label>
    <div data-automation-id="multiselectInputContainer"><ul data-automation-id="selectedItemList"><li data-automation-id="selectedItem">Linkedin</li></ul>
    <input data-uxi-widget-type="selectinput" style="display:none"></div></div>
  <div data-automation-id="formField-school" data-swipe-field="1"><label>School or University*</label>
    <div data-automation-id="multiselectInputContainer"><ul data-automation-id="selectedItemList"><li data-automation-id="selectedItem">Jaypee University of Information Technology</li></ul>
    <input data-uxi-widget-type="selectinput" style="display:none"></div></div>
  <div data-automation-id="formField-genderIdentity" data-swipe-field="2"><label>Please select the gender identity category that applies to you.</label>
    <button aria-haspopup="listbox" type="button">Select One</button></div>
  <div data-automation-id="formField-city" data-swipe-field="3"><label>City*</label><input type="text"></div>
</div></body>`;

// C (7 Dec, second try at Genpact): Enter on a search takes its only match and hides the input under the chosen item.
// "How did you hear" opens on categories; "Job Boards" lists boards without LinkedIn, so "LinkedIn" is searched for.
const SEARCHES = `<!doctype html><body><div data-automation-id="applyFlowMyInfoPage">
  <div data-automation-id="formField-source" data-swipe-field="0"><label>How Did You Hear About Us?*</label>
    <div data-automation-id="multiselectInputContainer"><ul data-automation-id="selectedItemList"></ul><input data-uxi-widget-type="selectinput" id="src"></div><div id="popup"></div></div>
  <div data-automation-id="formField-school" data-swipe-field="1"><label>School or University*</label>
    <div data-automation-id="multiselectInputContainer"><ul data-automation-id="selectedItemList"></ul><input data-uxi-widget-type="selectinput" id="sch"></div></div>
  <script>
    const popup = document.getElementById("popup");
    const show = (items) => { popup.innerHTML = items.map((t) => '<p data-automation-id="promptOption">' + t + "</p>").join(""); };
    const choose = (input, text) => { popup.innerHTML = ""; input.previousElementSibling.innerHTML = '<li data-automation-id="selectedItem">' + text + "</li>"; input.style.display = "none"; };
    const src = document.getElementById("src"), sch = document.getElementById("sch");
    src.addEventListener("click", () => show(["Campus", "Job Boards", "Social Media"]));
    popup.addEventListener("click", (e) => { if (e.target.textContent === "Job Boards") show(["BestJobs", "CN-51job", "CN-Boss"]); });
    src.addEventListener("keydown", (e) => { if (e.key === "Enter" && /linkedin/i.test(src.value)) choose(src, "Linkedin"); });
    sch.addEventListener("keydown", (e) => { if (e.key === "Enter" && /jaypee/i.test(sch.value)) choose(sch, "Jaypee University of Information Technology"); });
  </script>
</div></body>`;

// D (7 Dec, third try at Genpact): a required group of checkboxes whose labels pass no click to their boxes.
const GROUP = `<!doctype html><body><div data-automation-id="applyFlowPage">
  <div data-automation-id="formField-shift" data-swipe-field="0"><fieldset><legend>Please share your shift preference*</legend>
    ${["Night Job", "Day Job", "Flex Job", "Evening Job", "Rotating Shift"].map((text, at) => `<div><input type="checkbox" id="s${at}" style="opacity:0"><label onclick="event.preventDefault()">${text}</label></div>`).join("")}
  </fieldset></div>
</div></body>`;

// E (14 Dec, FIS "Do you have a PAN number?"): a click made by a script shows no tick; a person's mouse click does. F: the
// tick shows late. G: nothing ticks it.
const STUBBORN = (how: string) => `<!doctype html><body><div data-automation-id="applyFlowPage">
  <div data-automation-id="formField-pan" data-swipe-field="0"><fieldset><legend>Do you have a PAN number?*</legend>
    <div><input type="checkbox" id="p0"><label for="p0">Yes</label></div><div><input type="checkbox" id="p1"><label for="p1">No</label></div>
  </fieldset></div>
  <script>for (const box of document.querySelectorAll("input")) box.addEventListener("click", (e) => { ${how} });</script>
</div></body>`;

async function main() {
  check("chosen item that is the answer holds", promptHolds(["Jaypee University of Information Technology"], "Jaypee University of Information Technology", "school"));
  check("how did you hear: any chosen entry holds", promptHolds(["Linkedin"], "Job Board", "how_heard"));
  check("a different chosen item does not hold", !promptHolds(["IIT Delhi"], "Jaypee University of Information Technology", "school") && !promptHolds([], "x", "how_heard"));
  check("decline in the list's words", declineOption(["Man", "Woman", "I don't wish to answer"], "Decline to answer") === "I don't wish to answer");
  check("never a decline for a real answer", declineOption(["Man", "I don't wish to answer"], "Woman") === undefined);

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(PAGE);
    const at = (n: number) => `[data-swipe-field="${n}"]`;
    const values: ResolvedValue[] = [
      { key: "how_heard", label: "How Did You Hear About Us?", value: "LinkedIn", source: "user", selector: at(0), type: "text", required: true },
      { key: "school", label: "School or University", value: "Jaypee University of Information Technology", source: "resume", selector: at(1), type: "text", required: true },
      { key: "eeo_gender_identity", label: "Please select the gender identity category that applies to you.", value: "Decline to answer", source: "default", selector: at(2), type: "select", required: false },
      { key: "city", label: "City", value: "Delhi", source: "resume", selector: at(3), type: "text", required: true },
    ];
    const started = Date.now();
    let filled: Awaited<ReturnType<typeof workdayAdapter.fill>> = [];
    let error = "";
    try {
      filled = await workdayAdapter.fill(page, values);
    } catch (thrown) {
      error = thrown instanceof Error ? thrown.message.split("\n")[0] : String(thrown);
    }
    const seconds = (Date.now() - started) / 1000;
    check("the page filled without failing", error === "", error);
    check("A: boxes already holding the answer are left alone, no 30 s wait", filled.some((field) => field.key === "how_heard") && filled.some((field) => field.key === "school") && seconds < 25, `${seconds.toFixed(1)} s`);
    check("B: the optional list that never opens is left empty", !filled.some((field) => field.key === "eeo_gender_identity"));
    check("B: the page goes on to the next box", (await page.locator(`${at(3)} input`).inputValue()) === "Delhi");

    // A required dropdown that never opens still stops the run.
    await page.setContent(PAGE);
    const required = await workdayAdapter.fill(page, [{ ...values[2], required: true }]).then(() => "", (thrown: Error) => thrown.message);
    check("a required list that never opens still fails", required !== "");

    await page.setContent(SEARCHES);
    const searchStarted = Date.now();
    const searched = await workdayAdapter
      .fill(page, [
        { key: "how_heard", label: "How Did You Hear About Us?", value: "Job Board - Other", source: "user", selector: at(0), type: "text", required: true },
        { key: "school", label: "School or University", value: "Jaypee University of Information Technology", source: "resume", selector: at(1), type: "text", required: true },
      ])
      .then((fields) => ({ fields, error: "" }), (thrown: Error) => ({ fields: [], error: thrown.message.split("\n")[0] }));
    const searchSeconds = (Date.now() - searchStarted) / 1000;
    check("C: a search whose Enter chose the match ends there", searched.error === "" && searched.fields.length === 2 && searchSeconds < 40, `${searched.error} ${searchSeconds.toFixed(1)} s`);
    check("C: the chosen items are the answers", (await page.locator(`${at(0)} [data-automation-id="selectedItem"]`).innerText()) === "Linkedin" && (await page.locator(`${at(1)} [data-automation-id="selectedItem"]`).count()) === 1);
    for (const [answer, want] of [["Day Job", "Day Job"], ["Day Job, Flex Job", "Day Job|Flex Job"]] as const) {
      await page.setContent(GROUP);
      const group = await workdayAdapter
        .fill(page, [{ key: "shift_preference", label: "Please share your shift preference", value: answer, source: "guessed", selector: at(0), type: "checkbox-group", required: true }])
        .then(() => "", (thrown: Error) => thrown.message.split("\n")[0]);
      const ticked = await page.locator('input[type="checkbox"]').evaluateAll((inputs) => inputs.filter((input) => (input as HTMLInputElement).checked).map((input) => input.nextElementSibling?.textContent ?? "").join("|"));
      check(`D: "${answer}" ticks ${want}`, group === "" && ticked === want, `${group} ticked=${ticked}`);
    }
    for (const [name, how, works] of [
      ["E: a box only a real click ticks", "if (!e.isTrusted) e.preventDefault();", true],
      ["F: a tick that shows late is not clicked off", "if (!box.checked) return; e.preventDefault(); setTimeout(() => { box.checked = true; }, 500);", true],
      ["G: a box nothing ticks still stops the run", "e.preventDefault();", false],
    ] as const) {
      await page.setContent(STUBBORN(how));
      const said = await workdayAdapter
        .fill(page, [{ key: "pan", label: "Do you have a PAN number?", value: "Yes", source: "guessed", selector: at(0), type: "checkbox-group", required: true }])
        .then(() => "", (thrown: Error) => thrown.message.split("\n")[0]);
      await page.waitForTimeout(700);
      const state = await page.locator("input").evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).checked).join());
      check(name, works ? said === "" && state === "true,false" : /did not take the ticks/.test(said), `${said} ${state}`);
    }
  } finally {
    await browser.close();
  }
  console.log(failed === 0 ? "PASS workday-dropdown" : `FAIL workday-dropdown (${failed})`);
  process.exit(failed === 0 ? 0 : 1);
}
main();
