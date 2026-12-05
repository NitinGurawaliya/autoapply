import { expect, test, type Page } from "playwright/test";

// Y12 (docs/whatsapp-onboarding/TDD.md 7, design/sign-in-phone.html): the code screen, with POST /api/auth/phone/start and
// /verify stubbed in the page, so no code is sent and no session is made. Needs the app running with PHONE_SIGNIN=1 and
// WHATSAPP_ENABLED=1. npx playwright test tests/phone-sign-in.spec.ts

const NUMBER = "9000012345";

async function open(page: Page, verify: (code: string) => { status: number; body: object }) {
  const sent: string[] = [];
  // The opening splash plays once; the cookie it sets skips it.
  await page.context().addCookies([{ name: "swipeapply_opening_seen", value: "1", url: process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000" }]);
  await page.route("**/api/auth/phone/start", async (route) => {
    sent.push(String((route.request().postDataJSON() as { phone?: string }).phone));
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, resendIn: 30 }) });
  });
  await page.route("**/api/auth/phone/verify", async (route) => {
    const { code } = route.request().postDataJSON() as { code: string };
    const answer = verify(code);
    await route.fulfill({ status: answer.status, contentType: "application/json", body: JSON.stringify(answer.body) });
  });
  await page.route("**/feed", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<p>feed</p>" }));
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Sign in with your WhatsApp number" })).toBeVisible();
  return sent;
}

async function sendCode(page: Page) {
  await page.getByLabel("Mobile number").fill(NUMBER);
  await expect(page.getByLabel("Mobile number")).toHaveValue("90000 12345");
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByRole("heading", { name: "Enter the code" })).toBeVisible();
}

test("a short number is refused before anything is sent", async ({ page }) => {
  const sent = await open(page, () => ({ status: 200, body: { next: "/feed" } }));
  await page.getByLabel("Mobile number").fill("98765");
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByText("Enter your 10-digit mobile number.")).toBeVisible();
  expect(sent).toHaveLength(0);
});

test("the code screen masks the number, counts down and signs in on the sixth digit", async ({ page }) => {
  const sent = await open(page, (code) => (code === "246810" ? { status: 200, body: { next: "/feed" } } : { status: 400, body: { error: "wrong", triesLeft: 4 } }));
  await sendCode(page);
  expect(sent).toEqual([`+91${NUMBER}`]);
  await expect(page.getByText("+91 ••••• ••345")).toBeVisible();
  await expect(page.getByRole("button", { name: /Send again in \d+ s/ })).toBeDisabled();

  await page.getByLabel("6-digit code").fill("111111");
  await expect(page.getByText("That code isn't right. 4 tries left.")).toBeVisible();
  await expect(page.getByLabel("6-digit code")).toHaveAttribute("aria-invalid", "true");

  await page.getByLabel("6-digit code").fill("246810");
  await page.waitForURL("**/feed");
});

test("an expired code asks for a new one, and Change number goes back", async ({ page }) => {
  await open(page, () => ({ status: 400, body: { error: "expired" } }));
  await sendCode(page);
  await page.getByLabel("6-digit code").fill("123456");
  await expect(page.getByText(/expired/i).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Send a new code" })).toBeVisible();
  await page.getByRole("button", { name: "Change number" }).click();
  await expect(page.getByLabel("Mobile number")).toBeVisible();
});
