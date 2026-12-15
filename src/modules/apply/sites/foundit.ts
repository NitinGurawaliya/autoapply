import type { BrowserContext, Locator, Page } from "playwright";
import { livePage } from "../browser";
import type { SignInResult } from "./naukri";
import type { OtpStep } from "./naukriOtp";

/**
 * Foundit's sign-in (F4, docs/foundit/TASKS.md#f4; docs/foundit/TDD.md 13.5). Worker only.
 *
 * As Naukri's OTP connect (K8b): the agent enters the user's mobile number and the code Foundit texts on Foundit's own login
 * page, so the page makes every request itself. Its code request carries an invisible reCAPTCHA token that the page's own
 * script makes (read 14 Dec in its login bundle); nothing here makes, reads or answers one. Never a password. The code is
 * typed and forgotten: nothing here keeps, logs or reads back the number or the code, and a check on the page is the
 * user's (the phone shows the page, K8).
 *
 * The page as read signed out on 14 Dec (`/rio/login/seeker`, its login bundle's own words): one box `#userName` ("Email
 * ID / Phone Number"), "Login via OTP" (turns the password form into "Send OTP"), then "We've sent a verification code to
 * your phone number" with six boxes of one digit (`autocomplete=one-time-code`) and "Submit OTP". Signed in, the page's
 * own `/seeker-profile/api/rioMe` answers 200 with the account (401 signed out), and `/seeker/profile` sends a signed-out
 * visitor to `/rio/login`. The code screen shows only once a real code is sent, so its boxes are found when it shows.
 */

export const FOUNDIT_ORIGIN = "https://www.foundit.in";
const PROFILE_URL = `${FOUNDIT_ORIGIN}/seeker/profile`;
// The page's own "who am I": 401 signed out, 200 with the account signed in.
const SESSION_CALL = /^https:\/\/www\.foundit\.in\/seeker-profile\/api\/rioMe(?:[?#]|$)/i;
const LOGIN_PATH = /^https:\/\/www\.foundit\.in\/rio\/login(?:[/?#]|$)/i;

const ID_BOX = "#userName, input[name='userName']";
const OTP_MODE = /^Login via OTP$/i;
const SEND_TEXT = /^Send OTP$/i;
const SUBMIT_TEXT = /^(?:Submit OTP|Verify|Submit|Login|Continue)$/i;
// Foundit asks which email when a number has several (its "multiple email" modal): the person's choice, on the page.
const CHOOSE_ACCOUNT = "#multipleEmailExistModal:visible";
// What Foundit shows when it turns a number or a code away. Only the words are kept, never a digit. Not the boxes'
// own `border-error`: an input is never a message.
const ERROR_TEXT = "[role=alert]:visible, [class*='text-error' i]:visible, p[class*='error' i]:visible, span[class*='error' i]:visible, div[class*='toast' i]:visible";
const CHALLENGE = "iframe[src*='recaptcha/api2/bframe'], iframe[src*='recaptcha/enterprise/bframe'], iframe[src*='hcaptcha']";
const TYPE_DELAY_MS = 70;
const POLL_MS = 2000;

const MOBILE = /^\d{10}$/;

// The page's own session check, seen on the browser context (a sign-in can open and close pages): set once it answers 200.
const signedInSeen = new WeakMap<BrowserContext, { seen: boolean }>();
function watch(context: BrowserContext) {
  const known = signedInSeen.get(context);
  if (known) return known;
  const state = { seen: false };
  signedInSeen.set(context, state);
  context.on("response", (response) => {
    if (SESSION_CALL.test(response.url()) && response.status() === 200) state.seen = true;
  });
  return state;
}

async function visible(locator: Locator) {
  return locator.first().isVisible().catch(() => false);
}

/** A challenge frame on screen, or Foundit asking which account: the step goes to the person. */
async function personsStep(page: Page) {
  if (await visible(page.locator(CHOOSE_ACCOUNT))) return true;
  const frames = page.locator(CHALLENGE);
  const count = await frames.count().catch(() => 0);
  for (let index = 0; index < count; index += 1) {
    const box = await frames.nth(index).boundingBox().catch(() => null);
    if (box && box.width > 50 && box.height > 50) return true;
  }
  return false;
}

/** Foundit's own words for a refusal, with any digits taken out (it may repeat the number). */
async function refusal(page: Page) {
  const errors = page.locator(ERROR_TEXT);
  const count = Math.min(await errors.count().catch(() => 0), 8);
  for (let index = 0; index < count; index += 1) {
    const text = ((await errors.nth(index).innerText().catch(() => "")) || "").replace(/\d/g, "").replace(/\s+/g, " ").trim();
    if (text.length >= 4 && text.length <= 160) return text;
  }
  return null;
}

/** The code boxes once Foundit shows them: visible boxes the page marks for a one-time code (the full-code box is hidden). */
async function codeBoxes(page: Page) {
  const boxes = page.locator("input[autocomplete='one-time-code']:visible");
  const count = await boxes.count().catch(() => 0);
  const found: Locator[] = [];
  for (let index = 0; index < count; index += 1) {
    const box = boxes.nth(index);
    const size = await box.boundingBox().catch(() => null);
    if (size && size.width > 8 && size.height > 8) found.push(box);
  }
  return found;
}

/** Waits for one of the outcomes after a press, up to `ms`; `stale` is a message already on the page before the press. */
async function settle(page: Page, ms: number, done: () => Promise<OtpStep | null>, stale: string | null): Promise<OtpStep | null> {
  const deadline = Date.now() + ms;
  // The same words as before count as this press's answer once they have gone and come back (a second wrong code).
  let cleared = stale === null;
  while (Date.now() < deadline) {
    if (await personsStep(page)) return { state: "check" };
    const result = await done();
    if (result) return result;
    const message = await refusal(page);
    if (message === null) cleared = true;
    else if (message !== stale || cleared) return { state: "refused", message };
    await page.waitForTimeout(400);
  }
  return null;
}

/** A visible button (or Foundit's link-like span) whose words match. */
function pressable(page: Page, text: RegExp) {
  return page.locator("button:visible, [role=button]:visible, span.cursor-pointer:visible").filter({ hasText: text }).first();
}

/**
 * On Foundit's login page: "Login via OTP", the number, "Send OTP". `code_sent` once the code boxes show; `check` when a
 * challenge or the account choice shows; `refused` with Foundit's words (an unknown number, too many tries).
 */
export async function sendLoginCode(page: Page, mobile: string): Promise<OtpStep> {
  if (!MOBILE.test(mobile)) return { state: "refused", message: "Enter your 10-digit mobile number." };
  watch(page.context());
  if (await personsStep(page)) return { state: "check" };
  const idBox = page.locator(ID_BOX);
  await idBox.first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => undefined);
  if (!(await visible(idBox))) return { state: "refused", message: "Foundit's login did not offer a code. Try again in a minute." };
  // The password form first shows; "Login via OTP" turns it into the code form (a second press would turn it back).
  let send = pressable(page, SEND_TEXT);
  if (!(await send.isVisible().catch(() => false))) {
    const otpMode = pressable(page, OTP_MODE);
    if (!(await otpMode.isVisible().catch(() => false))) return { state: "refused", message: "Foundit's login did not offer a code. Try again in a minute." };
    await otpMode.click();
    send = pressable(page, SEND_TEXT);
    await send.waitFor({ state: "visible", timeout: 10_000 }).catch(() => undefined);
  }
  if (!(await send.isVisible().catch(() => false))) return { state: "refused", message: "Foundit's login did not offer a code. Try again in a minute." };
  const box = idBox.first();
  await box.click();
  await box.fill("");
  await box.pressSequentially(mobile, { delay: TYPE_DELAY_MS });
  for (let tries = 0; tries < 10 && (await send.isDisabled().catch(() => false)); tries += 1) await page.waitForTimeout(200);
  const stale = await refusal(page);
  await send.click();
  const outcome = await settle(page, 20_000, async () => ((await codeBoxes(page)).length > 0 ? { state: "code_sent" } : null), stale);
  return outcome ?? { state: "refused", message: "Foundit did not send a code. Try again in a minute." };
}

/**
 * Types Foundit's code into its code boxes and submits. `accepted` once the page's own session check answers signed in or
 * the page leaves the login; `refused` with Foundit's words for a wrong or expired code.
 */
export async function enterLoginCode(page: Page, code: string): Promise<OtpStep> {
  if (!/^\d{4,8}$/.test(code)) return { state: "refused", message: "Enter the code Foundit texted you." };
  const state = watch(page.context());
  if (await personsStep(page)) return { state: "check" };
  const boxes = await codeBoxes(page);
  if (boxes.length === 0) return { state: "refused", message: "Ask Foundit for a code first." };
  const stale = await refusal(page);
  if (boxes.length === 1) {
    await boxes[0].click();
    await boxes[0].fill("");
    await boxes[0].pressSequentially(code, { delay: TYPE_DELAY_MS });
  } else {
    // One digit a box; Foundit's own page moves the cursor along, so the first box takes the whole code as typing. The
    // boxes are emptied first: after a wrong code they still hold it, and a full box takes no more.
    for (const box of boxes) await box.fill("");
    await boxes[0].click();
    await page.keyboard.type(code, { delay: TYPE_DELAY_MS });
  }
  await page.waitForTimeout(800);
  const left = () => page.isClosed() || !LOGIN_PATH.test(page.url());
  if (!state.seen && !left()) {
    const submit = pressable(page, SUBMIT_TEXT);
    if (await submit.isVisible().catch(() => false)) await submit.click().catch(() => undefined);
  }
  const outcome = await settle(page, 20_000, async () => (state.seen || left() ? { state: "accepted" } : null), stale);
  return outcome ?? { state: "refused", message: "Foundit did not answer. Try again." };
}

/** A short first name for "Connected as ...", from Foundit's own account answer; null when it is not plainly there. */
export function firstNameOf(body: unknown): string | null {
  const top = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  for (const candidate of [top?.firstName, top?.displayName, top?.fullName]) {
    if (typeof candidate !== "string") continue;
    const first = candidate.trim().split(/\s+/)[0] ?? "";
    if (/^[\p{L}][\p{L}.'-]{0,39}$/u.test(first)) return first;
  }
  return null;
}

/** Whether the page is a signed-in Foundit page (a signed-out visitor is sent to the login). */
export function onSignedInPage(page: Page) {
  const url = page.url();
  return url.startsWith(`${FOUNDIT_ORIGIN}/seeker/`) && !LOGIN_PATH.test(url);
}

/** Opens Foundit's profile page and reports whether its own account check answers signed in (200; signed out 401). */
export async function confirmSignedIn(page: Page): Promise<{ signedIn: boolean; accountLabel: string | null }> {
  const awaited = page.waitForResponse((response) => SESSION_CALL.test(response.url()), { timeout: 20_000 });
  awaited.catch(() => undefined);
  await page.goto(PROFILE_URL, { waitUntil: "domcontentloaded", timeout: 30_000 });
  if (LOGIN_PATH.test(page.url())) return { signedIn: false, accountLabel: null };
  const response = await awaited.catch(() => null);
  if (!response || response.status() !== 200) return { signedIn: false, accountLabel: null };
  const body = await response.json().catch(() => null);
  return { signedIn: true, accountLabel: firstNameOf(body) };
}

/**
 * Waits for the person to sign in to Foundit in this window, up to `timeoutMs`: the page's own account check answers 200
 * or the page leaves the login for a signed-in page, confirmed once by opening the profile. Ends early when the window is
 * closed or `cancelled()` says the connection was withdrawn (Disconnect pressed meanwhile).
 */
export async function waitForSignIn(page: Page, timeoutMs: number, cancelled: () => Promise<boolean>): Promise<SignInResult> {
  const deadline = Date.now() + timeoutMs;
  let lastCancelCheck = 0;
  let nextConfirm = 0;
  const state = watch(page.context());
  while (Date.now() < deadline) {
    const current = livePage(page);
    if (!current) return { status: "closed" };
    if (Date.now() - lastCancelCheck > 5000) {
      lastCancelCheck = Date.now();
      if (await cancelled()) return { status: "cancelled" };
    }
    // Never moved while on the login: the person may be part way through it. Off it, on Foundit (its profile, its home),
    // or with the account check seen, the sign-in is confirmed.
    const url = current.url();
    if ((state.seen || url.startsWith(`${FOUNDIT_ORIGIN}/`)) && !LOGIN_PATH.test(url) && Date.now() >= nextConfirm) {
      await current.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => undefined);
      const confirmed = await confirmSignedIn(current).catch(() => ({ signedIn: false, accountLabel: null }));
      if (confirmed.signedIn) return { status: "signed_in", accountLabel: confirmed.accountLabel };
      // Not signed in after all: asked again only after a pause, so a half-finished sign-in is never interrupted twice in a row.
      state.seen = false;
      nextConfirm = Date.now() + 20_000;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return { status: "timeout" };
}
