// startuparena.gg discovery (owner, 8 Dec; slugSources/startupArena.ts): the companies of six Indian city maps that we
// don't have yet, each name's board guessed and checked on the board's own API, as list "startuparena". A board with one
// open India job of any age is added (anyIndia): the company is then read for the jobs it posts next.
// Workday is left out (no guessable identifier, and servers are refused). Daily on GitHub Actions ("startup-map" job).
//   npx tsx scripts/discover-startup-arena.ts            # dry run
//   npx tsx scripts/discover-startup-arena.ts --write    # record and add (production data)
import { db } from "../src/lib/db";
import { SEED_SOURCES, seedsFromText, verifySeeds, type SeedYield } from "../src/modules/jobs/boardSeeds";
import { normalName } from "../src/modules/jobs/discovery";
import { allowedList } from "../src/modules/jobs/slugSources/lists";
import { arenaGuesses, startupArenaCompanies } from "../src/modules/jobs/slugSources/startupArena";

const LIST = "startuparena";

async function main() {
  const write = process.argv.includes("--write");
  const list = allowedList(LIST);
  console.log(`${write ? "WRITE" : "DRY RUN (nothing is written)"}: list ${list.name} (${list.ownerApproved ?? list.licence})`);
  const companies = await startupArenaCompanies((line) => console.log(line));
  // A company we already read on any board is left alone (its jobs would come in twice).
  const ours = new Set((await db.company.findMany({ select: { name: true } })).map((row) => normalName(row.name)));
  const fresh = companies.filter((company) => arenaGuesses(company).every((guess) => !ours.has(guess)) && !ours.has(normalName(company.name)));
  console.log(`companies: ${companies.length}, not ours yet: ${fresh.length} (${fresh.reduce((sum, company) => sum + company.jobs, 0)} jobs listed on the map)`);
  const guesses = fresh.flatMap(arenaGuesses).join("\n");
  const totals: SeedYield[] = [];
  for (const source of SEED_SOURCES.filter((item) => item !== "workday")) {
    const slugs = seedsFromText(guesses, source).seeds.map((seed) => seed.slug);
    const result = await verifySeeds(source, slugs, { limit: 2000, write, from: `list:${LIST}`, anyIndia: true, log: (line) => console.log(line), lanes: source === "workable" ? 1 : undefined });
    const { examples, ...counts } = result;
    console.log(`YIELD ${JSON.stringify(counts)}`);
    if (examples.length > 0) console.log(`  passing: ${examples.join(", ")}`);
    totals.push(result);
  }
  console.log(`RESULT ${totals.map((item) => `${item.source} ${write ? item.added : item.passing} ${write ? "added" : "would pass"} (${item.indiaJobs} India jobs)`).join(", ")}`);
}

main()
  .catch((error: unknown) => {
    console.error("FAIL", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
