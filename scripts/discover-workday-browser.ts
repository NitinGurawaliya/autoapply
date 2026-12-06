// Workday discovery through the stealthy Chrome (4 Dec): discovery runs on GitHub's servers, which Cloudflare refuses
// on Workday since 17 Nov, so every tenant the crawl found since then was recorded as status "error" and never checked
// again (3,472 on 4 Dec). This checks them the way the browser ingest reads (scripts/ingest-workday-browser.ts): each
// list request runs as a fetch inside the tenant's own career page, and the board's own rule decides (boards.ts: at
// least MIN_INDIA_JOBS India jobs, one in the last 30 days). Passing tenants become Companies the daily browser read
// takes; every check is recorded (recordChecked). A refused or failed check leaves the row as it was, for the next run.
// Needs a screen (the Chrome is a visible window) and Python with seleniumbase (docs/STEALTHY-BROWSER.md).
//   npx tsx scripts/discover-workday-browser.ts [--limit 500] [--shard 0/2]
import { db } from "../src/lib/db";
import { guardUndiciParserAssertions } from "../src/lib/undici-guard";
import { openStealthyBoardReader } from "../src/modules/apply/board-reader";
import { BOARDS, checkCandidate, recordChecked, type Board } from "../src/modules/jobs/discovery";
import { fetchWorkday, workdayName } from "../src/modules/jobs/fetchers/workday";

function arg(name: string) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

const SLUG = /^[a-z0-9-]+\.wd\d{1,3}\/[A-Za-z0-9_-]+$/;

async function main() {
  guardUndiciParserAssertions();
  const workday = BOARDS.find((board) => board.source === "workday");
  if (!workday) throw new Error("no Workday board in discovery");
  const limit = Number(arg("--limit")) || 100000;
  const shard = arg("--shard")?.match(/^(\d+)\/(\d+)$/);
  const [part, parts] = shard ? [Number(shard[1]), Number(shard[2])] : [0, 1];
  if (part >= parts) throw new Error(`--shard ${part}/${parts}: k must be below n`);
  const rows = await db.discoveryCandidate.findMany({ where: { source: "workday", status: "error" }, orderBy: { name: "asc" }, select: { name: true, stage: true, from: true } });
  const shardOf = (text: string) => [...text].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7) % parts;
  const queue = rows.filter((row) => SLUG.test(row.name) && shardOf(row.name) === part).slice(0, limit);
  if (!queue.length) {
    console.log("discover-workday-browser: nothing to check");
    return;
  }
  const reader = await openStealthyBoardReader(shard ? `workday-discover-${part}of${parts}` : "workday-discover", {
    landing: (url) => {
      const site = url.pathname.match(/^\/wday\/cxs\/[^/]+\/([^/]+)/)?.[1];
      return site ? `${url.origin}/${site}` : `${url.origin}/`;
    },
  });
  if (!reader) {
    console.log("FAIL: the stealthy Chrome did not start (stealthy-browser.log says why)");
    process.exitCode = 1;
    return;
  }
  // The board as discovery checks it, its reads made inside the Chrome. A 404 or 410 is "not on the board"; any other
  // failure (a refusal, a timeout) is thrown and leaves the row for the next run.
  const board: Board = {
    ...workday,
    open: async (slug) => {
      if (!SLUG.test(slug)) return null;
      try {
        return await fetchWorkday(slug, { details: false, http: reader.http, pauseMs: 500 });
      } catch (error) {
        if (error instanceof Error && / (404|410)$/.test(error.message)) return null;
        throw error;
      }
    },
    nameOf: (slug) => workdayName(slug, reader.http).catch(() => null),
  };
  console.log(`discover-workday-browser: ${queue.length} tenants to check`);
  const started = Date.now();
  const totals = { checked: 0, added: 0, few: 0, gone: 0, failed: 0, duplicate: 0, indiaJobs: 0 };
  try {
    for (const [index, row] of queue.entries()) {
      const at = Date.now();
      // 4 Dec: a dropped database connection here ended the whole run at 377 of 1,810; inside the try it fails one row.
      try {
        // Workday serves one site under several spellings ("ABCFinancialServices", "abcfinancialservices"): a tenant we
        // already take in another case is not added twice (its jobs would come in twice).
        const twin = await db.company.findFirst({ where: { source: "workday", slug: { equals: row.name, mode: "insensitive" } }, select: { slug: true } });
        if (twin) {
          await db.discoveryCandidate.update({ where: { source_name: { source: "workday", name: row.name } }, data: { status: "duplicate", slug: twin.slug, checkedAt: new Date() } });
          totals.duplicate += 1;
          console.log(`${index + 1}/${queue.length} ${row.name} | duplicate of ${twin.slug}`);
          continue;
        }
        const result = await checkCandidate({ slugs: [row.name] }, board);
        const status = await recordChecked(board, { name: row.name, stage: row.stage, from: row.from }, result);
        totals.checked += 1;
        if (status === "added") {
          totals.added += 1;
          totals.indiaJobs += result.indiaJobs;
        } else if (status === "few_india_jobs") totals.few += 1;
        else totals.gone += 1;
        console.log(`${index + 1}/${queue.length} ${row.name} | ${status} | ${result.indiaJobs} India (${result.freshIndiaJobs} recent) | ${Math.round((Date.now() - at) / 1000)} s`);
      } catch (error) {
        totals.failed += 1;
        console.log(`${index + 1}/${queue.length} ${row.name} | FAILED ${error instanceof Error ? error.message.slice(0, 120) : "failed"}`);
      }
    }
  } finally {
    await reader.close();
  }
  console.log(`checked ${totals.checked} tenants in ${Math.round((Date.now() - started) / 1000)} s: ${totals.added} added (${totals.indiaJobs} India jobs), ${totals.few} too few India jobs, ${totals.gone} not on Workday, ${totals.duplicate} duplicates, ${totals.failed} failed`);
  console.log(`browser: ${reader.stats.origins} sites opened, ${reader.stats.requests} requests, ${reader.stats.refused} refused`);
}

main()
  .catch((error) => {
    console.error("FAIL", error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
