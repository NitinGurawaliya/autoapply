import type { BrowserContext, Page } from "playwright";
import { livePage } from "../browser";
import type { SignInResult } from "./naukri";
import type { OtpStep } from "./naukriOtp";
import { CHECK_TEXT, type PageRead } from "./read";

/**
 * LinkedIn's sign-in (L1, docs/linkedin/TDD.md 4.1). Worker only.
 *
 * LinkedIn has no phone-code login, so there is no OTP connect: the person signs in themselves on LinkedIn's own login
 * page in our window (owner, 18 Dec), with their own password, Google or a passkey, and answers any check LinkedIn
 * shows there (its email PIN, its puzzle). The agent types nothing, reads no form and never sees a password. Nothing of
 * the login pages is stored, logged or screenshotted; once signed in, the window's LinkedIn cookies are sealed
 * (connect.ts), which is all a direct apply needs (linkedinDirect.ts).
 *
 * Signed in, as read on 18 Dec: the session cookie `li_at` is set on .linkedin.com, the page leaves `/login`,
 * `/checkpoint/` (LinkedIn's checks) and `/uas/`, and LinkedIn's own `GET /voyager/api/me` (with the `csrf-token`
 * header LinkedIn's pages send, the JSESSIONID cookie's value) answers 200 with the member's first name.
 */

export const LINKEDIN_ORIGIN = "https://www.linkedin.com";
const FEED_URL = `${LINKEDIN_ORIGIN}/feed/`;
// Pages where the person is still signing in: the login, LinkedIn's checks, its older sign-in paths and the sign-up.
const SIGNING_IN = /^https:\/\/(?:www\.)?linkedin\.com\/(?:login|checkpoint|uas|authwall|signup|start)(?:[/?#]|$)/i;
const POLL_MS = 2000;

/** A short first name for "Connected as ...", from LinkedIn's own `/voyager/api/me`; null when it is not plainly there. */
export function firstNameOf(body: unknown): string | null {
  const top = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  const mini = top?.miniProfile && typeof top.miniProfile === "object" ? (top.miniProfile as Record<string, unknown>) : null;
  for (const candidate of [mini?.firstName, top?.firstName]) {
    if (typeof candidate !== "string") continue;
    const first = candidate.trim().split(/\s+/)[0] ?? "";
    if (/^[\p{L}][\p{L}.'-]{0,39}$/u.test(first)) return first;
  }
  return null;
}

/** The JSESSIONID cookie's value as LinkedIn's pages send it in `csrf-token` (without its quotes); null when unset. */
export function csrfOf(cookies: Array<{ name: string; value: string }>): string | null {
  const value = cookies.find((cookie) => cookie.name === "JSESSIONID")?.value;
  return value ? value.replace(/^"|"$/g, "") : null;
}

async function sessionCookies(context: BrowserContext) {
  return (await context.cookies(LINKEDIN_ORIGIN).catch(() => [])).filter((cookie) => /(^|\.)linkedin\.com$/i.test(cookie.domain.replace(/^\./, "")));
}

/** Whether the page is a signed-in LinkedIn page (off the login and its checks, on linkedin.com). */
export function onSignedInPage(page: Page) {
  const url = page.url();
  return /^https:\/\/(?:www\.)?linkedin\.com\//i.test(url) && !SIGNING_IN.test(url);
}

/** Asks LinkedIn's own "who am I" with the window's cookies: signed in on a 200, with the first name. */
export async function confirmSignedIn(page: Page): Promise<{ signedIn: boolean; accountLabel: string | null }> {
  const cookies = await sessionCookies(page.context());
  const csrf = csrfOf(cookies);
  if (!cookies.some((cookie) => cookie.name === "li_at") || !csrf) return { signedIn: false, accountLabel: null };
  // From the page itself, so it leaves through the window's own proxy like every other request of the window (a
  // context.request would leave from this computer when Chrome is attached over CDP).
  if (!page.url().startsWith(`${LINKEDIN_ORIGIN}/`)) return { signedIn: false, accountLabel: null };
  const answer = await page
    .evaluate(async (token) => {
      const res = await fetch("/voyager/api/me", { headers: { "csrf-token": token, "x-restli-protocol-version": "2.0.0", accept: "application/json" }, credentials: "include" });
      return { status: res.status, body: res.status === 200 ? await res.json().catch(() => null) : null };
    }, csrf)
    .catch(() => null);
  if (!answer || answer.status !== 200) return { signedIn: false, accountLabel: null };
  return { signedIn: true, accountLabel: firstNameOf(answer.body) };
}

/**
 * Waits for the person to sign in to LinkedIn in this window, up to `timeoutMs`: the session cookie is set and the page
 * has left the login and its checks, confirmed once by LinkedIn's own account call. Ends early when the window is
 * closed or `cancelled()` says the connection was withdrawn (Disconnect pressed meanwhile). A check LinkedIn shows
 * (`/checkpoint/`) is the person's: the wait goes on through it.
 */
export async function waitForSignIn(page: Page, timeoutMs: number, cancelled: () => Promise<boolean>): Promise<SignInResult> {
  const deadline = Date.now() + timeoutMs;
  let lastCancelCheck = 0;
  let nextConfirm = 0;
  while (Date.now() < deadline) {
    const current = livePage(page);
    if (!current) return { status: "closed" };
    if (Date.now() - lastCancelCheck > 5000) {
      lastCancelCheck = Date.now();
      if (await cancelled()) return { status: "cancelled" };
    }
    if (onSignedInPage(current) && Date.now() >= nextConfirm) {
      const hasSession = (await sessionCookies(current.context())).some((cookie) => cookie.name === "li_at");
      if (hasSession) {
        await current.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => undefined);
        const confirmed = await confirmSignedIn(current).catch(() => ({ signedIn: false, accountLabel: null }));
        if (confirmed.signedIn) return { status: "signed_in", accountLabel: confirmed.accountLabel };
        // Not signed in after all: asked again only after a pause, so a half-finished sign-in is never interrupted twice.
        nextConfirm = Date.now() + 20_000;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return { status: "timeout" };
}

/** Opens LinkedIn's feed and reports whether the window is signed in (a signed-out visitor lands on the login). */
export async function openSignedIn(page: Page) {
  await page.goto(FEED_URL, { waitUntil: "domcontentloaded", timeout: 30_000 });
  return onSignedInPage(page) ? confirmSignedIn(page) : { signedIn: false, accountLabel: null };
}

// LinkedIn has no phone-code login (L1): a streamed connect cannot send it a number or a code. The person signs in on
// LinkedIn's own page in the window instead.
const NO_CODE: OtpStep = { state: "refused", message: "LinkedIn has no sign-in by text code. Sign in on LinkedIn's own page in the window." };
export async function sendLoginCode(): Promise<OtpStep> {
  return NO_CODE;
}
export async function enterLoginCode(): Promise<OtpStep> {
  return NO_CODE;
}

/**
 * The shared reader's read of LinkedIn's public, signed-out job pages (L5, docs/linkedin/TDD.md 10.1): its own signed-out
 * window opens the search or job page, as a visitor's browser does, and takes the HTML that page is. No account, no
 * cookie of a user's, no signature. LinkedIn sending the window to its login or sign-up wall is a refusal for this
 * reader; a check page is a check; 429 and 999 (LinkedIn's "too many") a refusal. A search past its last card answers 400.
 */
export async function readPublicPage(page: Page, url: string): Promise<PageRead> {
  let response;
  try {
    response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  } catch (error) {
    return { ok: false, stop: "error", detail: `LinkedIn's page did not open (${error instanceof Error ? error.message.slice(0, 80) : "error"})` };
  }
  if (SIGNING_IN.test(page.url())) return { ok: false, stop: "refused", detail: "LinkedIn sent the signed-out window to its sign-in wall" };
  const status = response?.status() ?? 0;
  if (status === 429 || status === 999 || status === 403) return { ok: false, stop: "refused", detail: `LinkedIn refused the page (${status})` };
  if (status !== 200) return { ok: false, stop: "error", detail: `LinkedIn answered ${status}` };
  const html = (await response?.text().catch(() => "")) ?? "";
  if (CHECK_TEXT.test(html.slice(0, 20000)) && !/jobPosting|job-search-card|top-card-layout/.test(html)) return { ok: false, stop: "challenge", detail: "LinkedIn showed a check" };
  return { ok: true, json: { html } };
}
