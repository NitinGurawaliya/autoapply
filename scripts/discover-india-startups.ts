// Indian startups hiring junior engineers (owner, 14 Dec; slugSources/indiaStartups.ts): the companies of the fixed list
// that we don't have yet, each one's board guessed from its name and website and taken from the board links its own
// website publishes, then checked on the board's own API, as list "indiastartups". A board with one open India job of
// any age is added (anyIndia): the company is then read for the jobs it posts next. Only the boards we apply on;
// Workday is left out (servers are refused there).
//   npx tsx scripts/discover-india-startups.ts            # dry run
//   npx tsx scripts/discover-india-startups.ts --write    # record and add (production data)
//   --skip workable,ashby   leave these boards out of this run (Workable answers 429 for a while after many calls)
import { db } from "../src/lib/db";
import { APPLY_BOARDS } from "../src/modules/jobs/pool";
import { SEED_SOURCES, seedsFromText, verifySeeds, type SeedYield } from "../src/modules/jobs/boardSeeds";
import { normalName } from "../src/modules/jobs/discovery";
import { allowedList } from "../src/modules/jobs/slugSources/lists";
import { INDIA_STARTUPS, indiaStartupGuesses } from "../src/modules/jobs/slugSources/indiaStartups";

const LIST = "indiastartups";

async function main() {
  const write = process.argv.includes("--write");
  const list = allowedList(LIST);
  console.log(`${write ? "WRITE" : "DRY RUN (nothing is written)"}: list ${list.name} (${list.ownerApproved ?? list.licence})`);
  // A company we already read on any board is left alone (its jobs would come in twice).
  const ours = new Set((await db.company.findMany({ select: { name: true } })).map((row) => normalName(row.name)));
  const fresh = INDIA_STARTUPS.filter((company) => !ours.has(normalName(company.name)) && indiaStartupGuesses(company).every((guess) => !ours.has(normalName(guess))));
  console.log(`companies: ${INDIA_STARTUPS.length}, not ours yet: ${fresh.length} (${fresh.filter((company) => company.boards?.length).length} publish a board link)`);
  const text = fresh.flatMap((company) => [...(company.boards ?? []), ...indiaStartupGuesses(company)]).join("\n");
  const totals: SeedYield[] = [];
  const skipAt = process.argv.indexOf("--skip");
  const skip = skipAt >= 0 ? (process.argv[skipAt + 1] ?? "").split(",") : [];
  for (const source of SEED_SOURCES.filter((item) => item !== "workday" && APPLY_BOARDS.includes(item) && !skip.includes(item))) {
    const slugs = seedsFromText(text, source).seeds.filter((seed) => seed.source === source).map((seed) => seed.slug);
    const result = await verifySeeds(source, slugs, { limit: 5000, write, from: `list:${LIST}`, anyIndia: true, log: (line) => console.log(line), lanes: source === "workable" ? 1 : undefined });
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
