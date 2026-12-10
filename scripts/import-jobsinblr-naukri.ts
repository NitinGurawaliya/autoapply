// jobsinblr.in's Naukri jobs into our Naukri pool, daily (owner, 9 Dec: the site's owner permits reading its API; daily
// since 11 Dec, .github/workflows/jobs.yml "jobsinblr"). Reads only jobs new to us posted in the last --days, stamps the
// ones we hold that it still lists as seen, and writes each company's numbers (modules/jobs/jobsinblrIngest.ts).
//   npx tsx scripts/import-jobsinblr-naukri.ts [--days 7]           # dry run: reads, counts, writes nothing
//   npx tsx scripts/import-jobsinblr-naukri.ts [--days 7] --write   # production data
import { db } from "../src/lib/db";
import { ingestJobsinblrNaukri, JOBSINBLR_DEFAULT_DAYS } from "../src/modules/jobs/jobsinblrIngest";

async function main() {
  const write = process.argv.includes("--write");
  const at = process.argv.indexOf("--days");
  const days = at >= 0 ? Number(process.argv[at + 1]) : JOBSINBLR_DEFAULT_DAYS;
  if (!Number.isFinite(days) || days <= 0 || days > 60) throw new Error("--days must be 1 to 60");
  const started = Date.now();
  console.log(write ? "WRITE" : "DRY RUN (nothing is written)");
  const run = await ingestJobsinblrNaukri({ days, write, log: (line) => console.log(line) });
  console.log(`jobsinblr done in ${Math.round((Date.now() - started) / 1000)} s: ${JSON.stringify(run)}`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
