// K19: Hirist's apply flow, read in the user's own signed-in session and never pressed (docs/hirist/TDD.md 4.4).
// Run in the screen image (the user's own proxy session, their saved sign-in):
//   node --import tsx scripts/hirist-apply-probe.ts [--job <hirist job id>]
// Opens one job page and its screening page and prints: the page's own calls (method, status, path, JSON key names),
// the visible buttons and form controls (type, name, placeholder, text), and what the apply control says. Nothing is
// clicked, typed or submitted; no value of the user's profile is printed (the review page is not read for text).
import { db } from "../src/lib/db";
import { openBrowser } from "../src/modules/apply/browser";
import { confirmSignedIn } from "../src/modules/apply/sites/hirist";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function keysOf(value: unknown, depth = 0): string {
  if (Array.isArray(value)) return value.length === 0 ? "[]" : `[${keysOf(value[0], depth + 1)}]×${value.length}`;
  if (value && typeof value === "object") {
    if (depth > 2) return "{…}";
    return `{${Object.entries(value as Record<string, unknown>).map(([key, inner]) => (inner && typeof inner === "object" ? `${key}:${keysOf(inner, depth + 1)}` : key)).join(",")}}`;
  }
  return typeof value;
}

async function controls(page: import("playwright").Page, label: string, withText: boolean) {
  const rows = await page.locator("input:visible, textarea:visible, select:visible, button:visible, [role=radio]:visible, [role=checkbox]:visible, [role=button]:visible").evaluateAll(
    (nodes, showText) =>
      nodes.map((node) => {
        const element = node as HTMLInputElement;
        return {
          tag: element.tagName.toLowerCase(),
          type: element.type || element.getAttribute("role") || null,
          name: element.name || null,
          placeholder: element.placeholder || null,
          required: element.required || element.getAttribute("aria-required") === "true" || null,
          disabled: element.disabled === true || element.getAttribute("aria-disabled") === "true" || null,
          text: showText ? (element.innerText || "").trim().slice(0, 50) : undefined,
        };
      }),
    withText,
  );
  console.log(`\n== ${label}: ${rows.length} visible controls`);
  for (const row of rows.slice(0, 45)) console.log(JSON.stringify(row));
}

async function main() {
  const at = process.argv.indexOf("--job");
  const connection = await db.siteConnection.findFirst({ where: { site: "hirist", status: "connected" }, select: { userId: true } });
  if (!connection) throw new Error("no connected Hirist account");
  const job = await db.job.findFirst({ where: { source: "hirist", closedAt: null, ...(at > 0 ? { externalId: process.argv[at + 1] } : {}) }, select: { externalId: true, applyUrl: true } });
  if (!job) throw new Error("no Hirist job");
  // The saved sign-in, never written back: persist is off.
  const session = await openBrowser("https://www.hirist.tech/", connection.userId, { site: "hirist", persist: false });
  const page = session.page;
  const seen: string[] = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (!/hirist/i.test(url.host) || !/json/i.test(response.headers()["content-type"] ?? "")) return;
    if (/audit-uba|getLatestBlogs|data\/industry|billboard|courses-list|logs\./i.test(url.host + url.pathname)) return;
    const line = `${response.request().method()} ${response.status()} ${url.host}${url.pathname.replace(/[0-9]{4,}/g, "<id>")}${url.search.replace(/(jobcode|jobId|id)=\d+/g, "$1=<id>").slice(0, 80)}`;
    void response
      .json()
      .then((json) => seen.push(`${line} ${keysOf(json).slice(0, 380)}`))
      .catch(() => seen.push(line));
  });
  try {
    await page.waitForLoadState("domcontentloaded", { timeout: 20_000 }).catch(() => undefined);
    const confirmed = await confirmSignedIn(page).catch(() => ({ signedIn: false, accountLabel: null }));
    console.log(`signed in: ${confirmed.signedIn} (name read: ${confirmed.accountLabel !== null})`);
    await sleep(6000);
    seen.length = 0;
    await page.goto(job.applyUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
    await sleep(3000);
    console.log(`\njob page: ${new URL(page.url()).pathname.replace(/[0-9]+$/, "<id>")}`);
    await controls(page, "job page", true);
    console.log("\njob page calls:");
    seen.forEach((line) => console.log(line));
    seen.length = 0;
    await sleep(8000);
    const target = `https://www.hirist.tech/job/${job.externalId}/screening`;
    await page.goto(target, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
    await sleep(3000);
    console.log(`\nscreening page landed on: ${new URL(page.url()).pathname.replace(/[0-9]+/g, "<id>")}`);
    await controls(page, "screening page", true);
    console.log("\nscreening page calls:");
    seen.forEach((line) => console.log(line));
  } finally {
    await session.close();
    await db.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
