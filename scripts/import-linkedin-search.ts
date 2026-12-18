// L3 (docs/linkedin/TASKS.md#l3): LinkedIn Easy Apply jobs for one user, from LinkedIn's own job search through the
// user's own session and proxy (a read, as LinkedIn's search page does).
//
// node --env-file=<worker env> node_modules/tsx/dist/cli.mjs scripts/import-linkedin-search.ts --email <user> [--days 7] [--pages 2] [--max 40] [--write]
//   1. For each of the user's role searches (by track, below), reads LinkedIn's Easy Apply search in India, newest first,
//      at the user's experience levels, up to --pages pages of 25, pausing between pages (config/rules.json
//      signed_in_sources.linkedin: searches_per_run, seconds_between_pages).
//   2. Keeps the cards on the user's tracks, no intern and no senior, lead or manager titles, not already held.
//   3. Reads each kept job's own record for its description (a read; at most --max), skipping applied and offsite ones.
//   4. --write: stores them as LinkedIn jobs (storeSiteListings("linkedin")). Without --write nothing is stored.
import { db } from "../src/lib/db";
import { classifyTitle, tracksOf } from "../src/modules/jobs/functions";
import { storeSiteListings } from "../src/modules/jobs/ingest";
import { linkedinListing } from "../src/modules/jobs/fetchers/linkedinJobs";
import { LinkedinDirect, readLinkedinJob, readLinkedinSearch, type LinkedinCard } from "../src/modules/apply/sites/linkedinDirect";
import { sourceRules } from "../src/modules/governance";
import type { SiteListing } from "../src/modules/jobs/fetchers/siteListing";

function arg(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : undefined;
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const SENIOR = /\b(senior|sr\.?|lead|principal|staff|architect|manager|head|director|vp|vice president|avp)\b/i;
const INTERN = /\bintern(ship)?s?\b|\btrainee\b/i;
// Searches per track: the roles a candidate on that track applies for.
const SEARCHES: Record<string, string[]> = {
  ml_ai: ["ai engineer", "machine learning engineer", "generative ai engineer", "llm engineer"],
  fullstack: ["full stack developer", "mern stack developer"],
  backend: ["backend developer", "python developer", "node js developer"],
  frontend: ["react developer", "frontend developer"],
};
/** LinkedIn's experience levels (2 entry, 3 associate, 4 mid-senior) for a candidate's years. */
function levelsFor(years: number) {
  return years <= 2 ? [2, 3] : years <= 5 ? [3, 4] : [4];
}

async function main() {
  const email = arg("email");
  if (!email) throw new Error("usage: --email <user> [--days 7] [--pages 2] [--max 40] [--write]");
  const days = Number(arg("days") ?? 7);
  const rules = sourceRules("linkedin");
  const pages = Number(arg("pages") ?? rules?.pages_per_search ?? 2);
  const max = Number(arg("max") ?? 40);
  const pauseMs = (rules?.seconds_between_pages ?? 8) * 1000;
  const write = process.argv.includes("--write");
  const user = await db.user.findUniqueOrThrow({ where: { email }, select: { id: true, profile: { select: { tracks: true, currentTitle: true, skills: true, experience: true, yearsExperience: true } } } });
  if (!user.profile) throw new Error("the user has no profile");
  const userTracks = tracksOf(user.profile);
  const tracks = new Set([...userTracks, "software"]);
  const levels = levelsFor(user.profile.yearsExperience ?? 0);
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  const queries = [...new Set(userTracks.flatMap((track) => SEARCHES[track] ?? []))].slice(0, rules?.searches_per_run ?? 4);
  console.log(`${write ? "WRITE" : "DRY RUN (nothing is stored)"}: ${queries.length} searches (${queries.join(", ")}), levels ${levels.join(",")}, posted in the last ${days} days`);

  const held = new Set((await db.job.findMany({ where: { source: "linkedin" }, select: { externalId: true } })).map((row) => row.externalId));
  const direct = await LinkedinDirect.open(user.id);
  const kept = new Map<string, LinkedinCard>();
  const reasons: Record<string, number> = {};
  const count = (key: string) => (reasons[key] = (reasons[key] ?? 0) + 1);
  let cardsRead = 0;
  const listings: SiteListing[] = [];
  try {
    for (const query of queries) {
      for (let page = 0; page < pages; page += 1) {
        const reply = await direct.search(query, { start: page * 25, count: 25, days, experience: levels });
        if (reply.status !== 200) {
          console.log(`  "${query}" page ${page + 1}: LinkedIn answered ${reply.status}, stopping`);
          if ([401, 403, 429, 999].includes(reply.status)) throw new Error(`LinkedIn refused the search (${reply.status}); stopped`);
          break;
        }
        const { cards, total } = readLinkedinSearch(reply.json);
        cardsRead += cards.length;
        if (page === 0) console.log(`  "${query}": ${total} Easy Apply jobs`);
        for (const card of cards) {
          if (kept.has(card.jobId)) continue;
          if (held.has(card.jobId)) count("held");
          else if (!tracks.has(classifyTitle(card.title).track ?? "")) count("off_track");
          else if (SENIOR.test(card.title) || INTERN.test(card.title)) count("senior_or_intern");
          else kept.set(card.jobId, card);
        }
        await sleep(pauseMs);
        if (cards.length < 25) break;
      }
    }
    console.log(`search: ${cardsRead} cards read, ${kept.size} kept; dropped ${JSON.stringify(reasons)}; ${Math.round(direct.bytes() / 1024)} kB so far`);
    for (const [jobId] of [...kept].slice(0, max)) {
      const reply = await direct.job(jobId);
      const read = reply.status === 200 ? readLinkedinJob(reply.json) : null;
      const listing = read?.kind === "easy_apply" ? linkedinListing(jobId, reply.json) : null;
      if (listing) listings.push(listing);
      else console.log(`  ${jobId}: not stored (${reply.status} ${read?.kind ?? ""})`);
      if ([401, 403, 429, 999].includes(reply.status)) throw new Error(`LinkedIn refused a job read (${reply.status}); stopped`);
      await sleep(2500);
    }
  } finally {
    await direct.close();
  }
  console.log(`details: ${listings.length} usable, ${Math.round(direct.bytes() / 1024)} kB through the proxy in all`);
  for (const listing of listings) console.log(`  ${listing.externalId}  ${listing.title.slice(0, 55)} | ${listing.company.name.slice(0, 35)} | ${listing.location.slice(0, 35)} | ${String(listing.raw.experience ?? "")}`);
  if (!write) return;
  const stored = await storeSiteListings("linkedin", listings, since);
  console.log(`stored: ${JSON.stringify(stored)}`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
