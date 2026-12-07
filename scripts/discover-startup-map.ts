// Bangalore Startup Map discovery (owner, 8 Dec; slugSources/startupMap.ts): reads every company page's job-board
// links and checks the boards we don't know yet through the daily discovery's own path (boardSeeds.ts verifySeeds →
// recordChecked), as list "bangalorestartupmap". Daily on GitHub Actions (.github/workflows/jobs.yml, "startup-map").
// Owner, 8 Dec: every board the map links is kept, old jobs or none (its company is in Bangalore, and we want to be the
// first to see what it posts next), and boards once checked are checked again each day (recheck).
// Workday is left out: Cloudflare refuses its reads from servers, and the laptop's browser discovery checks it.
//   npx tsx scripts/discover-startup-map.ts            # dry run: what would be checked
//   npx tsx scripts/discover-startup-map.ts --write    # record and add (production data)
import { db } from "../src/lib/db";
import { SEED_SOURCES, seedsFromText, verifySeeds, type SeedYield } from "../src/modules/jobs/boardSeeds";
import { allowedList } from "../src/modules/jobs/slugSources/lists";
import { startupMapBoardLinks } from "../src/modules/jobs/slugSources/startupMap";

const LIST = "bangalorestartupmap";

async function main() {
  const write = process.argv.includes("--write");
  const list = allowedList(LIST);
  console.log(`${write ? "WRITE" : "DRY RUN (nothing is written)"}: list ${list.name} (${list.ownerApproved ?? list.licence})`);
  const { urls, seeds } = seedsFromText(await startupMapBoardLinks((line) => console.log(line)));
  console.log(`board links: ${urls}, board identifiers: ${seeds.length}`);
  const totals: SeedYield[] = [];
  for (const source of SEED_SOURCES.filter((item) => item !== "workday")) {
    const slugs = seeds.filter((seed) => seed.source === source).map((seed) => seed.slug);
    if (slugs.length === 0) continue;
    const result = await verifySeeds(source, slugs, { limit: 500, write, from: `list:${LIST}`, recheck: true, watchAll: true, log: (line) => console.log(line), lanes: source === "workable" ? 1 : undefined });
    const { examples, ...counts } = result;
    console.log(`YIELD ${JSON.stringify(counts)}`);
    if (examples.length > 0) console.log(`  passing: ${examples.join(", ")}`);
    totals.push(result);
  }
  console.log(`RESULT ${totals.map((item) => `${item.source} ${item.added} added`).join(", ") || "no boards"}`);
}

main()
  .catch((error: unknown) => {
    console.error("FAIL", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
