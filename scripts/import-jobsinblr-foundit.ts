// jobsinblr.in's Foundit jobs that Foundit applies to itself, matched to one user (owner, 15 Dec: "from jobsinblr bring
// jobs that just apply on foundit directly for past 2 days ... matching jobs only").
//
// node --env-file=<worker env> node_modules/tsx/dist/cli.mjs scripts/import-jobsinblr-foundit.ts --email <user> [--days 2] [--max-resolve 300] [--write]
//   1. Walks jobsinblr's 25 city hubs for jobs listed via Foundit, posted in the last --days.
//   2. Keeps titles on the user's tracks (or "software"), no intern and no senior, lead or manager titles.
//   3. Reads each one's jobsinblr record: its Foundit job id and the years it asks (at most the user's + 1).
//   4. Reads Foundit's own job details for it (a read, through the user's proxy and session; never canJobApply, which
//      applies): kept only when Foundit takes the application itself (founditTakesApply).
//   5. --write: stores them as Foundit jobs (storeSiteListings("foundit")); then run scripts/after-ingest-now.ts so they
//      are embedded, labelled and read for the feed. Without --write nothing is stored.
import { db } from "../src/lib/db";
import { jobsinblrDetail, jobsinblrNaukriJobs } from "../src/modules/jobs/fetchers/jobsinblrNaukri";
import { founditLinkOf, founditListingOf, minYearsOf } from "../src/modules/jobs/fetchers/jobsinblrFoundit";
import { JOBSINBLR_CITIES } from "../src/modules/jobs/slugSources/jobsinblr";
import { classifyTitle, tracksOf } from "../src/modules/jobs/functions";
import { storeSiteListings } from "../src/modules/jobs/ingest";
import { FounditDirect, founditTakesApply } from "../src/modules/apply/sites/founditDirect";
import type { SiteListing } from "../src/modules/jobs/fetchers/siteListing";

function arg(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : undefined;
}

const SENIOR = /\b(senior|sr\.?|lead|principal|staff|architect|manager|head|director|vp|vice president|avp)\b/i;
const INTERN = /\bintern(ship)?s?\b|\btrainee\b/i;

async function main() {
  const email = arg("email");
  if (!email) throw new Error("usage: --email <user> [--days 2] [--max-resolve 300] [--write]");
  const days = Number(arg("days") ?? 2);
  const maxResolve = Number(arg("max-resolve") ?? 300);
  const write = process.argv.includes("--write");
  const user = await db.user.findUniqueOrThrow({ where: { email }, select: { id: true, profile: { select: { tracks: true, currentTitle: true, skills: true, experience: true, yearsExperience: true } } } });
  if (!user.profile) throw new Error("the user has no profile");
  const tracks = new Set([...tracksOf(user.profile), "software"]);
  const maxYears = (user.profile.yearsExperience ?? 0) + 1;
  // Midnight UTC of the first day: jobsinblr dates its postings by day.
  const since = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()) - days * 24 * 60 * 60 * 1000);
  console.log(`${write ? "WRITE" : "DRY RUN (nothing is stored)"}: tracks ${[...tracks].join(",")}, at most ${maxYears} years asked, posted since ${since.toISOString().slice(0, 10)}`);

  const started = Date.now();
  const { jobs, failedPages } = await jobsinblrNaukriJobs(JOBSINBLR_CITIES, () => undefined, ["foundit"]);
  const recent = jobs.filter((job) => new Date(job.postedAt).getTime() >= since.getTime());
  const titled = recent.filter((job) => {
    const track = classifyTitle(job.title).track;
    return track !== null && tracks.has(track) && !SENIOR.test(job.title) && !INTERN.test(job.title);
  });
  console.log(`jobsinblr: ${jobs.length} via Foundit (${failedPages} pages failed), ${recent.length} in the last ${days} days, ${titled.length} on the user's tracks (${Math.round((Date.now() - started) / 1000)} s)`);

  const held = new Set((await db.job.findMany({ where: { source: "foundit" }, select: { externalId: true } })).map((row) => row.externalId));
  const candidates: Array<{ id: string; detail: NonNullable<Awaited<ReturnType<typeof jobsinblrDetail>>>; jobId: string }> = [];
  let tooSenior = 0;
  let noLink = 0;
  for (let at = 0; at < titled.length; at += 8) {
    const batch = await Promise.all(titled.slice(at, at + 8).map(async (job) => ({ id: job.id, detail: await jobsinblrDetail(job.id) })));
    for (const { id, detail } of batch) {
      if (!detail) continue;
      const found = founditLinkOf(detail);
      if (!found) {
        noLink += 1;
        continue;
      }
      const min = minYearsOf(detail);
      if (min !== null && min > maxYears) {
        tooSenior += 1;
        continue;
      }
      if (!held.has(found.jobId)) candidates.push({ id, detail, jobId: found.jobId });
    }
  }
  console.log(`records: ${candidates.length} new to us within ${maxYears} years (${tooSenior} ask more, ${noLink} with no Foundit link)`);

  // Foundit's own details for each, through the user's proxy and session: a read only.
  const direct = await FounditDirect.open(user.id);
  const listings: SiteListing[] = [];
  const reasons: Record<string, number> = {};
  let resolved = 0;
  try {
    for (const candidate of candidates.slice(0, maxResolve)) {
      resolved += 1;
      const reply = await direct.detail(candidate.jobId);
      if (reply.status === 401 || reply.status === 403) {
        reasons[`refused_${reply.status}`] = (reasons[`refused_${reply.status}`] ?? 0) + 1;
        if ((reasons[`refused_${reply.status}`] ?? 0) >= 3) break;
        continue;
      }
      const verdict = founditTakesApply(reply.json);
      const key = verdict.ok ? (verdict.questionnaire ? "applies_with_questions" : "applies") : verdict.reason;
      reasons[key] = (reasons[key] ?? 0) + 1;
      if (!verdict.ok) continue;
      const listing = founditListingOf(candidate.id, candidate.detail);
      if (listing) listings.push({ ...listing, raw: { ...listing.raw, founditQuestionnaire: verdict.questionnaire } });
    }
  } finally {
    await direct.close();
  }
  console.log(`foundit details: ${resolved} read, ${Math.round(direct.bytes() / 1024)} kB through the proxy: ${JSON.stringify(reasons)}`);
  for (const listing of listings) console.log(`  ${listing.externalId}  ${listing.title.slice(0, 60)} | ${listing.company.name.slice(0, 40)} | ${listing.location.slice(0, 40)} | ${String(listing.raw.experience ?? "")}`);
  if (!write) return;
  const stored = await storeSiteListings("foundit", listings, since.getTime());
  console.log(`stored: ${JSON.stringify(stored)}`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
