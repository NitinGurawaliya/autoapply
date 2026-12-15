// F4 (docs/foundit/TASKS.md#f4): Foundit's sign-in steps, offline, against a page laid out like Foundit's login.
//
// npx tsx scripts/foundit-otp-test.ts
//   No Foundit, no proxy: a local Chromium opens pages served at Foundit's own address (routed, nothing leaves this
//   machine) with the controls its login bundle has (read 14 Dec): #userName, the password box, "Login via OTP" (a link-like
//   span that turns the form into "Send OTP"), then six one-digit boxes marked one-time-code beside a hidden full-code box,
//   and "Submit OTP"; the page's own account check /seeker-profile/api/rioMe (401 signed out, 200 signed in) and
//   /seeker/profile sending a signed-out visitor to /rio/login. The code screen's layout is the bundle's until a real code is
//   sent (the owner's connect, F4 Done). Made-up numbers and codes only; the real login is never opened.
import { chromium } from "playwright";
import { enterLoginCode, firstNameOf, sendLoginCode, waitForSignIn } from "../src/modules/apply/sites/foundit";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const RIGHT_CODE = "123456";
const ORIGIN = "https://www.foundit.in";

// Foundit's login: "0000000000" is unknown, "1111111111" has several emails (Foundit asks which), the right code signs in and
// the page goes to the dashboard, whose script asks the account check.
const LOGIN = `<!doctype html><html><body><form id="f" onsubmit="return false">
<input id="userName" name="userName" placeholder="Enter Email ID / Phone Number">
<div id="pw"><input id="password" name="password" type="password"></div>
<button id="loginSubmit" type="submit">Login</button>
<p id="err" class="text-error text-xs"></p>
<div class="mt-5 text-center"><span id="mode" class="text-brand-primary cursor-pointer text-sm font-medium">Login via OTP</span></div>
</form>
<div id="code" style="display:none"><p>We’ve sent a verification code to your phone number</p>
<input type="tel" maxlength="6" autocomplete="one-time-code" class="absolute h-1 w-1 opacity-0" style="position:absolute;width:1px;height:1px;opacity:0">
${[0, 1, 2, 3, 4, 5].map(() => `<input class="d" type="text" inputmode="numeric" maxlength="1" autocomplete="one-time-code" style="width:40px;height:40px">`).join("")}
<button id="submit" type="button">Submit OTP</button><p id="cerr" class="text-error"></p></div>
<div id="multipleEmailExistModal" style="display:none">This mobile number is already linked to multiple email addresses.</div>
<script>
  const q = (s) => document.querySelector(s);
  fetch("/seeker-profile/api/rioMe").catch(() => {});
  let otp = false;
  q("#mode").onclick = () => { otp = !otp; q("#pw").style.display = otp ? "none" : "block"; q("#loginSubmit").textContent = otp ? "Send OTP" : "Login"; q("#mode").textContent = otp ? "Login via Password" : "Login via OTP"; };
  q("#loginSubmit").onclick = () => {
    if (!otp) return;
    const v = q("#userName").value;
    if (v === "0000000000") { q("#err").textContent = "Invalid Phone Number. Check again or register to continue"; return; }
    if (v === "1111111111") { q("#multipleEmailExistModal").style.display = "block"; return; }
    q("#f").style.display = "none"; q("#code").style.display = "block"; document.querySelectorAll("#code .d")[0].focus();
  };
  const boxes = [...document.querySelectorAll("#code .d")];
  boxes.forEach((b, i) => { b.oninput = () => { q("#cerr").textContent = ""; if (b.value && boxes[i + 1]) boxes[i + 1].focus(); }; });
  q("#submit").onclick = async () => {
    const code = boxes.map((b) => b.value).join("");
    if (code !== "${RIGHT_CODE}") { q("#cerr").textContent = "Incorrect OTP, please try again"; return; }
    await fetch("/__test/signin");
    location.href = "/seeker/dashboard";
  };
</script></body></html>`;

const SIGNED_IN_PAGE = `<!doctype html><html><body><h1>Hi, Seeker</h1><script>fetch("/seeker-profile/api/rioMe").catch(() => {});</script></body></html>`;

async function session() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  let signedIn = false;
  await context.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (url.pathname === "/__test/signin") {
      signedIn = true;
      return json(200, {});
    }
    if (url.pathname === "/seeker-profile/api/rioMe") return signedIn ? json(200, { firstName: null, displayName: "Asha Rao", fullName: "Asha Rao", id: 1 }) : json(401, { error: { message: "Authentication required" }, status: 401 });
    if (url.pathname.startsWith("/seeker/")) {
      if (!signedIn) return route.fulfill({ status: 307, headers: { location: `/rio/login?return_url=${encodeURIComponent(url.pathname)}` } });
      return route.fulfill({ status: 200, contentType: "text/html", body: SIGNED_IN_PAGE });
    }
    return route.fulfill({ status: 200, contentType: "text/html", body: LOGIN });
  });
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/rio/login/seeker`, { waitUntil: "domcontentloaded" });
  return { browser, page };
}

async function run() {
  const { browser, page } = await session();
  try {
    const bad = await sendLoginCode(page, "98765");
    check("a number that is not ten digits is refused before anything is typed", bad.state === "refused" && (await page.inputValue("#userName")) === "", JSON.stringify(bad));
    const unknown = await sendLoginCode(page, "0000000000");
    check("Foundit's own refusal of an unknown number comes back in its words, without digits", unknown.state === "refused" && unknown.message.includes("Invalid Phone Number") && !/\d/.test(unknown.message), JSON.stringify(unknown));
    check("the form stays on the code form after a refusal (Login via OTP is not pressed back)", (await page.textContent("#loginSubmit")) === "Send OTP");
    const sent = await sendLoginCode(page, "9876543210");
    check("a mobile number turns the form to OTP, sends, and gets to the code boxes", sent.state === "code_sent", JSON.stringify(sent));
    const none = await enterLoginCode(page, "12");
    check("a code that is not four to eight digits is refused", none.state === "refused");
    const wrong = await enterLoginCode(page, "654321");
    check("a wrong code comes back in Foundit's words, without digits", wrong.state === "refused" && wrong.message.includes("Incorrect OTP") && !/\d/.test(wrong.message), JSON.stringify(wrong));
    const right = await enterLoginCode(page, RIGHT_CODE);
    check("the right code is typed into emptied boxes, submitted and accepted", right.state === "accepted", JSON.stringify(right));
    const done = await waitForSignIn(page, 20_000, async () => false);
    check("the sign-in is confirmed by Foundit's own account check, with the first name", done.status === "signed_in" && done.accountLabel === "Asha", JSON.stringify(done));
  } finally {
    await browser.close();
  }
}

async function others() {
  const choose = await session();
  try {
    const several = await sendLoginCode(choose.page, "1111111111");
    check("Foundit asking which email is the person's step (check), not a refusal", several.state === "check", JSON.stringify(several));
  } finally {
    await choose.browser.close();
  }
  const { browser, page } = await session();
  try {
    const timeout = await waitForSignIn(page, 3_000, async () => false);
    check("signed out on the login, the wait ends at its limit and never reports a sign-in", timeout.status === "timeout", JSON.stringify(timeout));
    check("the wait never moved the page off the login", /\/rio\/login/.test(page.url()), page.url());
    const cancelled = await waitForSignIn(page, 20_000, async () => true);
    check("a withdrawn connection ends the wait at once", cancelled.status === "cancelled", JSON.stringify(cancelled));
    await page.close();
    const closed = await waitForSignIn(page, 3_000, async () => false);
    check("a closed window ends the wait", closed.status === "closed", JSON.stringify(closed));
  } finally {
    await browser.close();
  }
  check("the first name comes from displayName when firstName is empty", firstNameOf({ firstName: null, displayName: "Asha Rao" }) === "Asha");
  check("no name is made up from a number or an email", firstNameOf({ displayName: "9876543210" }) === null && firstNameOf({ fullName: "a@b.c" }) === null);
}

(async () => {
  await run();
  await others();
  console.log(failed === 0 ? "PASS foundit-otp-test" : `FAIL foundit-otp-test (${failed})`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
