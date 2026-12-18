import { openBrowser } from "../src/modules/apply/browser";
import { driverOf } from "../src/modules/apply/sites/drivers";

/**
 * The LinkedIn shared reader's read, once, stored nowhere (L5, docs/linkedin/TDD.md 10.1): the reader's own signed-out
 * window (its own proxy address, never a user's) opens one public Easy Apply search page and the first new job's page,
 * and parses them as the reader does. Prints PASS when the page gave cards, and the job page a description.
 *   node --env-file=<worker env> node_modules/tsx/dist/cli.mjs scripts/linkedin-reader-check.ts [--keyword "ai engineer"] [--years 1]
 */
function arg(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : undefined;
}

async function main() {
  const reader = driverOf("linkedin").reader;
  if (!reader) throw new Error("LinkedIn has no reader");
  const keyword = arg("keyword") ?? "ai engineer";
  const years = Number(arg("years") ?? 1);
  const session = await openBrowser(reader.frontUrl, "reader-check-linkedin", { site: "linkedin", fresh: true, persist: false });
  let ok = false;
  try {
    const url = reader.searchUrl({ keyword, location: null, experience: years }, 1, 7, "search");
    const read = await reader.readSearch(session.page, url);
    if (!read.ok) throw new Error(`search: ${read.stop} (${read.detail})`);
    const page = reader.parseSearch(read.json);
    console.log(`search "${keyword}", ${years} years: ${page.listings.length} cards, ${page.skipped} skipped`);
    for (const listing of page.listings.slice(0, 5)) console.log(`  ${listing.externalId}  ${listing.title.slice(0, 50)} | ${listing.company.name.slice(0, 30)} | ${listing.location.slice(0, 35)} | ${listing.postedAt.toISOString().slice(0, 10)}`);
    const first = page.listings[0];
    if (!first) throw new Error("no cards");
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const job = await reader.readJob(session.page, first.applyUrl, first.externalId);
    if (!job.ok) throw new Error(`job page: ${job.stop} (${job.detail})`);
    const detailed = reader.parseDetail(first, job.json);
    console.log(`job page ${first.externalId}: ${detailed.description.length} characters of description; level ${String(detailed.raw.experience ?? "?")}; ${String(detailed.raw.employment ?? "?")}; posted ${detailed.postedAt.toISOString()}`);
    ok = page.listings.length > 0 && detailed.description.length > 200;
  } finally {
    await session.close();
  }
  console.log(ok ? "PASS linkedin-reader-check" : "FAIL linkedin-reader-check");
  process.exit(ok ? 0 : 1);
}

main().catch((error) => {
  console.log(`FAIL linkedin-reader-check: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
