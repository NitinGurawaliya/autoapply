// jobsinblr.in discovery (owner, 9 Dec; slugSources/jobsinblr.ts): the companies its API lists on a board we apply on,
// that we don't read yet. Each company's board address (from one job's apply links) and name guesses are checked on the
// board's own API; a board with one open India job of any age is added (anyIndia) and read for its jobs from then on.
//   npx tsx scripts/discover-jobsinblr.ts            # dry run
//   npx tsx scripts/discover-jobsinblr.ts --write    # record and add (production data)
//   --recheck   also check again boards checked before (the scheduled run checks only new ones: twice a day, rechecking
//               every Workday address got 76 refusals in one run, 11 Dec)
import { db } from "../src/lib/db";
import { APPLY_BOARDS } from "../src/modules/jobs/pool";
import { SEED_SOURCES, seedsFromText, verifySeeds, type SeedSource, type SeedYield } from "../src/modules/jobs/boardSeeds";
import { normalName } from "../src/modules/jobs/discovery";
import { allowedList } from "../src/modules/jobs/slugSources/lists";
import { jobsinblrApplyLinks, jobsinblrCompanies, jobsinblrGuesses } from "../src/modules/jobs/slugSources/jobsinblr";

const LIST = "jobsinblr";

async function main() {
  const write = process.argv.includes("--write");
  const list = allowedList(LIST);
  console.log(`${write ? "WRITE" : "DRY RUN (nothing is written)"}: list ${list.name} (${list.ownerApproved ?? list.licence})`);
  const sources = SEED_SOURCES.filter((source) => APPLY_BOARDS.includes(source));
  const companies = await jobsinblrCompanies((line) => console.log(line));
  const ours = new Set((await db.company.findMany({ select: { name: true } })).map((row) => normalName(row.name)));
  const perSource = new Map<SeedSource, string[]>();
  let fresh = 0;
  const lanes = companies.flatMap((company) => Object.entries(company.via).filter(([via]) => (sources as string[]).includes(via)).map(([via, jobId]) => ({ company, via: via as SeedSource, jobId })));
  console.log(`companies: ${companies.length}, on a board we apply on: ${new Set(lanes.map((lane) => lane.company.name)).size}`);
  // A company we already read under its name is left alone (its jobs would come in twice); verifySeeds skips known slugs.
  const todo = lanes.filter((lane) => !ours.has(normalName(lane.company.name)) && jobsinblrGuesses(lane.company).every((guess) => !ours.has(guess)));
  for (let i = 0; i < todo.length; i += 4) {
    await Promise.all(
      todo.slice(i, i + 4).map(async ({ company, via, jobId }) => {
        const links = await jobsinblrApplyLinks(jobId);
        const lines = perSource.get(via) ?? [];
        lines.push(...links, ...jobsinblrGuesses(company));
        perSource.set(via, lines);
        fresh += 1;
      }),
    );
  }
  console.log(`not ours yet: ${fresh} company boards`);
  const totals: SeedYield[] = [];
  for (const source of sources) {
    const text = (perSource.get(source) ?? []).join("\n");
    const slugs = seedsFromText(text, source).seeds.filter((seed) => seed.source === source).map((seed) => seed.slug);
    if (slugs.length === 0) continue;
    const result = await verifySeeds(source, slugs, { limit: 5000, write, from: `list:${LIST}`, anyIndia: true, recheck: process.argv.includes("--recheck"), log: (line) => console.log(line), lanes: source === "workable" ? 1 : undefined });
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
