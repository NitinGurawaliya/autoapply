// K19 (docs/hirist/TASKS.md#k19): the Hirist adapter on real jobs, in the user's own signed-in session, pressing nothing.
//   node --import tsx scripts/hirist-dry-run.ts [<hirist job id> ...]     (default: the three newest stored Hirist jobs)
// Per job: opens its page, reads what the page offers (apply, already applied, expired, the company's own site, signed out)
// and whether it has screening questions (Hirist's own questionnaire for it, opened by address; read, never answered).
// No Apply, no Next, no typing. Run in the screen image: the user's own proxy session, their saved sign-in, never written back.
import { db } from "../src/lib/db";
import { openBrowser } from "../src/modules/apply/browser";
import { askedOf, hiristApply } from "../src/modules/apply/sites/hiristApply";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const ids = process.argv.slice(2).filter((arg) => /^\d+$/.test(arg));
  const connection = await db.siteConnection.findFirst({ where: { site: "hirist", status: "connected" }, select: { userId: true } });
  if (!connection) throw new Error("no connected Hirist account");
  const jobs = await db.job.findMany({
    where: { source: "hirist", closedAt: null, applyVia: null, ...(ids.length > 0 ? { externalId: { in: ids } } : {}) },
    orderBy: { postedAt: "desc" },
    take: ids.length > 0 ? ids.length : 3,
    select: { externalId: true, applyUrl: true },
  });
  const session = await openBrowser("https://www.hirist.tech/", connection.userId, { site: "hirist", persist: false });
  const page = session.page;
  let questionnaire: unknown = null;
  page.on("response", (response) => {
    if (/assessmentapi\.hirist\.tech\/v1\/questionnaire/.test(response.url())) void response.json().then((json) => (questionnaire = json)).catch(() => undefined);
  });
  try {
    await page.waitForLoadState("domcontentloaded", { timeout: 20_000 }).catch(() => undefined);
    for (const job of jobs) {
      await sleep(10_000);
      await page.goto(job.applyUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
      const read = await hiristApply.readJobPage(page);
      await sleep(8_000);
      questionnaire = null;
      await page.goto(`https://www.hirist.tech/job/${job.externalId}/screening`, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
      await sleep(2_500);
      const questions = askedOf(questionnaire);
      console.log(`job ${job.externalId}: ${read.kind === "state" ? read.state : `stop ${read.stop}`}; screening questions: ${questions.length === 0 ? "none (Apply sends at once)" : `${questions.length} (${questions.filter((q) => q.mandatory).length} mandatory, ${questions.filter((q) => q.options.length > 0).length} with options)`}`);
    }
    console.log("nothing was pressed or typed");
  } finally {
    await session.close();
    await db.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
