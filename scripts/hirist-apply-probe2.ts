// K19: which Hirist jobs ask screening questions, and the questionnaire's structure; read only, nothing is pressed or typed.
//   node --import tsx scripts/hirist-apply-probe2.ts [--count 6]
// Per job: the job page's own detail (apply status and counts, numbers only), then its screening page: the questionnaire
// the page fetched (employer-written question text cut to 70 characters, types, options count) or that it has none.
import { db } from "../src/lib/db";
import { openBrowser } from "../src/modules/apply/browser";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function describe(value: unknown, depth = 0, key = ""): string {
  if (Array.isArray(value)) return value.length === 0 ? "[]" : `[${describe(value[0], depth + 1, key)}]x${value.length}`;
  if (value && typeof value === "object") {
    if (depth > 6) return "{...}";
    return `{${Object.entries(value as Record<string, unknown>).map(([name, inner]) => `${name}:${describe(inner, depth + 1, name)}`).join(", ")}}`;
  }
  if (typeof value === "string") return JSON.stringify(value.slice(0, 70));
  return String(value);
}

async function main() {
  const at = process.argv.indexOf("--count");
  const count = at > 0 ? Number(process.argv[at + 1]) || 6 : 6;
  const connection = await db.siteConnection.findFirst({ where: { site: "hirist", status: "connected" }, select: { userId: true } });
  if (!connection) throw new Error("no connected Hirist account");
  const jobs = await db.job.findMany({ where: { source: "hirist", closedAt: null }, orderBy: { postedAt: "desc" }, take: count, select: { externalId: true, applyUrl: true } });
  const session = await openBrowser("https://www.hirist.tech/", connection.userId, { site: "hirist", persist: false });
  const page = session.page;
  let detail: unknown = null;
  let questionnaire: unknown = null;
  page.on("response", (response) => {
    const url = response.url();
    if (/gladiator\.hirist\.tech\/job\/detail\?/.test(url)) void response.json().then((json) => (detail = json)).catch(() => undefined);
    if (/assessmentapi\.hirist\.tech\/v1\/questionnaire/.test(url)) void response.json().then((json) => (questionnaire = json)).catch(() => undefined);
  });
  try {
    await page.waitForLoadState("domcontentloaded", { timeout: 20_000 }).catch(() => undefined);
    let first = true;
    for (const job of jobs) {
      if (!first) await sleep(10_000);
      first = false;
      detail = null;
      questionnaire = null;
      await page.goto(job.applyUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
      await sleep(2500);
      const d = (detail as { data?: Record<string, unknown> } | null)?.data ?? {};
      const buttons = await page.locator("button:visible").evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).innerText.trim()).filter((text) => /apply|applied|follow|chat/i.test(text)));
      console.log(`\njob ${job.externalId}: applyStatus=${d.applyStatus} applyCount=${typeof d.applyCount === "string" ? d.applyCount.length + " chars" : d.applyCount} externalApplyUrl=${d.applyUrl ? "yes" : "no"} hasExpired=${d.hasExpired} assessmentFlags=${d.assessmentFlags} mediaResume=${d.mediaResume} buttons=${JSON.stringify(buttons)}`);
      await sleep(8000);
      await page.goto(`https://www.hirist.tech/job/${job.externalId}/screening`, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
      await sleep(2500);
      const landed = new URL(page.url()).pathname.replace(/[0-9]+/g, "<id>");
      const fields = await page.locator("textarea:visible, input:visible:not([type=hidden]), [role=radio]:visible, [role=checkbox]:visible, select:visible").count();
      const next = await page.locator("button:visible").evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).innerText.trim()).filter((text) => text.length > 0 && text.length < 24));
      const q = (questionnaire as { data?: unknown[] } | null)?.data;
      console.log(`  screening: landed ${landed}, form controls ${fields}, buttons ${JSON.stringify(next)}, questionnaire ${Array.isArray(q) ? (q.length === 0 ? "none" : describe(q[0]).slice(0, 1500)) : "not fetched"}`);
    }
  } finally {
    await session.close();
    await db.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
