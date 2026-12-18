// Foundit jobs Foundit applies to itself, from Foundit's own search, matched to one user (owner, 15 Dec: jobsinblr's
// Foundit jobs were 2 of 208 applicable, "Foundit search" instead).
//
// node --env-file=<worker env> node_modules/tsx/dist/cli.mjs scripts/import-foundit-search.ts --email <user> [--days 2] [--pages 3] [--write]
//   1. For each of the user's role searches (below), reads Foundit's search, newest first, through the user's proxy and
//      session (a read, as its search page does), up to --pages pages or until the rows are older than --days.
//   2. Keeps the rows Foundit applies to itself (ORGANIC, quick apply, no redirect, open, not already applied) on the
//      user's tracks, no intern and no senior, lead or manager titles, asking at most the user's years + 1.
//   3. Reads each kept job's details for its description (a read; never canJobApply, which applies).
//   4. --write: stores them as Foundit jobs (storeSiteListings("foundit")). Without --write nothing is stored.
//   Every row Foundit sends to a board we apply on (its redirectUrl: Greenhouse, Lever, SmartRecruiters, Workday ...) adds
//   that board as a company (modules/jobs/outsideBoards.ts, owner 18 Dec), so the hourly ingest reads it from the board.
import { db } from "../src/lib/db";
import { founditRows, founditSearchListing, minYearsOfRow, postedOf, rowRefusal, type FounditRow } from "../src/modules/jobs/fetchers/founditSearch";
import { classifyTitle, tracksOf } from "../src/modules/jobs/functions";
import { storeSiteListings } from "../src/modules/jobs/ingest";
import { addOutsideBoards, outsideBoardOfLink, type OutsideBoard } from "../src/modules/jobs/outsideBoards";
import { FounditDirect } from "../src/modules/apply/sites/founditDirect";
import type { SiteListing } from "../src/modules/jobs/fetchers/siteListing";

function arg(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : undefined;
}

const SENIOR = /\b(senior|sr\.?|lead|principal|staff|architect|manager|head|director|vp|vice president|avp)\b/i;
const INTERN = /\bintern(ship)?s?\b|\btrainee\b/i;
// Searches per track: the roles a candidate on that track applies for.
const SEARCHES: Record<string, string[]> = {
  ml_ai: ["ai engineer", "machine learning engineer", "generative ai", "llm engineer"],
  fullstack: ["full stack developer", "mern stack developer"],
  backend: ["backend developer", "python developer", "node js developer"],
  frontend: ["react developer", "frontend developer"],
};

async function main() {
  const email = arg("email");
  if (!email) throw new Error("usage: --email <user> [--days 2] [--pages 3] [--write]");
  const days = Number(arg("days") ?? 2);
  const pages = Number(arg("pages") ?? 3);
  const write = process.argv.includes("--write");
  const user = await db.user.findUniqueOrThrow({ where: { email }, select: { id: true, profile: { select: { tracks: true, currentTitle: true, skills: true, experience: true, yearsExperience: true } } } });
  if (!user.profile) throw new Error("the user has no profile");
  const userTracks = tracksOf(user.profile);
  const tracks = new Set([...userTracks, "software"]);
  const maxYears = (user.profile.yearsExperience ?? 0) + 1;
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  const queries = [...new Set(userTracks.flatMap((track) => SEARCHES[track] ?? []))];
  console.log(`${write ? "WRITE" : "DRY RUN (nothing is stored)"}: ${queries.length} searches, at most ${maxYears} years asked, posted in the last ${days} days`);

  const held = new Set((await db.job.findMany({ where: { source: "foundit" }, select: { externalId: true } })).map((row) => row.externalId));
  const direct = await FounditDirect.open(user.id);
  const kept = new Map<string, FounditRow>();
  const reasons: Record<string, number> = {};
  const count = (key: string) => (reasons[key] = (reasons[key] ?? 0) + 1);
  let rowsRead = 0;
  const listings: SiteListing[] = [];
  // Rows Foundit sends to a board we apply on (owner, 18 Dec): the board is added, whatever the row's track or level.
  const outside: Array<OutsideBoard & { name: string }> = [];
  const outsideSeen = new Set<string>();
  try {
    for (const query of queries) {
      for (let page = 0; page < pages; page += 1) {
        const reply = await direct.search(query, { start: page * 100, experience: `0~${maxYears}` });
        if (reply.status !== 200) {
          console.log(`  "${query}" page ${page + 1}: ${reply.status}, stopping this search`);
          break;
        }
        const rows = founditRows(reply.json);
        rowsRead += rows.length;
        let recent = 0;
        for (const row of rows) {
          const posted = postedOf(row);
          if (!posted || posted.getTime() < since) continue;
          recent += 1;
          const jobId = String(row.jobId);
          const redirect = typeof row.redirectUrl === "string" ? row.redirectUrl.trim() : "";
          const board = redirect && !outsideSeen.has(jobId) ? outsideBoardOfLink(redirect) : null;
          if (redirect) outsideSeen.add(jobId);
          if (board) outside.push({ ...board, name: String(row.companyName ?? "").replace(/^\*+$/, "").trim() });
          if (kept.has(jobId) || held.has(jobId)) continue;
          const refusal = rowRefusal(row);
          if (refusal) {
            count(refusal);
            continue;
          }
          const title = String(row.title ?? "");
          const track = classifyTitle(title).track;
          if (!track || !tracks.has(track)) count("off_track");
          else if (SENIOR.test(title) || INTERN.test(title)) count("senior_or_intern");
          else if ((minYearsOfRow(row) ?? 0) > maxYears) count("asks_more_years");
          else kept.set(jobId, row);
        }
        if (rows.length < 100 || recent === 0) break;
      }
    }
    console.log(`search: ${rowsRead} rows read, ${kept.size} kept; dropped ${JSON.stringify(reasons)}; ${Math.round(direct.bytes() / 1024)} kB so far`);
    for (const [jobId, row] of kept) {
      const reply = await direct.detail(jobId);
      const listing = reply.status === 200 ? founditSearchListing(row, reply.json) : null;
      if (listing) listings.push(listing);
      else console.log(`  ${jobId}: details not usable (${reply.status})`);
    }
  } finally {
    await direct.close();
  }
  console.log(`details: ${listings.length} usable, ${Math.round(direct.bytes() / 1024)} kB through the proxy in all`);
  for (const listing of listings) console.log(`  ${listing.externalId}  ${listing.title.slice(0, 55)} | ${listing.company.name.slice(0, 35)} | ${listing.location.slice(0, 35)} | ${String(listing.raw.experience ?? "")}${listing.raw.founditQuestionnaire ? " | questions" : ""}`);
  console.log(`outside: ${outsideSeen.size} rows Foundit sends elsewhere, ${outside.length} to a board we apply on`);
  const routed = await addOutsideBoards(outside, { write, from: "list:foundit", addedBy: "foundit", log: (line) => console.log(`  ${line}`) });
  console.log(`outside boards: ${JSON.stringify(routed)}`);
  if (!write) return;
  const stored = await storeSiteListings("foundit", listings, since);
  console.log(`stored: ${JSON.stringify(stored)}`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
