/**
 * jobsinblr.in's Naukri jobs (and its Workday and Hirist ones), once a day (owner, 11 Dec: "make the jobsinblr import run daily … only save new jobs …
 * save per company data properly just like job boards"; the site's owner permits reading its API, 9 Dec). ARCHITECTURE
 * 6.20 "jobsinblr.in's Naukri jobs".
 *
 * - The list: jobsinblr's city hubs, which hold about the last two weeks of postings (fetchers/jobsinblrNaukri.ts).
 * - New only: a job is read (its record, for the Naukri page or the board it is applied on) when we hold no job with
 *   its jobsinblr id and it was posted in the last `days`. Jobs we hold are never rewritten.
 * - Seen: a job we hold that the list still shows is stamped `fetchedAt` now, so storeSiteListings' 14-day unseen
 *   sweep keeps it open. One the list no longer shows is not closed here: the hubs drop a job when it is two weeks old,
 *   not when it closes (11 Dec: all 13,236 missing ones were 2+ weeks old and every one checked was still live). It
 *   closes 14 days after it was last seen, or when an apply finds it gone, like any Naukri job.
 * - Per company, as the board ingest writes it: `lastFetchedAt`, `lastFetchCount` (the jobs jobsinblr lists for it
 *   today), `indiaOpen` (its open India jobs with us), `lastIndiaAt`, and its logo when it had none.
 */
import { db } from "@/lib/db";
import { boardFromUrl, verifySeeds, type SeedSource } from "./boardSeeds";
import { normalName } from "./discovery";
import { jobsinblrDetail, jobsinblrNaukriJobs, listingOf, naukriGroupOf, naukriJobId, type JobsinblrDetail, type JobsinblrHubJob } from "./fetchers/jobsinblrNaukri";
import type { SiteListing } from "./fetchers/siteListing";
import { DEFAULT_INGEST_DAYS, storeSiteListings, type SiteStoreResult } from "./ingest";
import { ingestJobsinblrHirist, type JobsinblrHiristRun } from "./jobsinblrHirist";
import { ingestJobsinblrWorkday, workdayPostingOf, type JobsinblrWorkdayRun } from "./jobsinblrWorkday";
import { APPLY_BOARDS } from "./pool";
import { JOBSINBLR_CITIES } from "./slugSources/jobsinblr";

const DAY_MS = 24 * 60 * 60 * 1000;
const LANES = 4;
// Postgres takes at most 32,767 values in one statement.
const CHUNK = 5000;
export const JOBSINBLR_DEFAULT_DAYS = 7;

/** Which listed jobs are ours already (stamp them seen) and which are new and recent enough to read. Pure. */
export function planJobsinblr(hub: JobsinblrHubJob[], imported: ReadonlySet<string>, now: number, days: number) {
  const since = now - days * DAY_MS;
  const seen: string[] = [];
  const todo: JobsinblrHubJob[] = [];
  let old = 0;
  for (const job of hub) {
    if (imported.has(job.id)) seen.push(job.id);
    else if (new Date(job.postedAt).getTime() >= since) todo.push(job);
    else old += 1;
  }
  return { seen, todo, old };
}

/** A company's slug: Naukri's group from its logo, else the Naukri company we hold under that name, else its name. */
export function companySlugOf(name: string, logo: string | null | undefined, byName: ReadonlyMap<string, string>): string | null {
  const group = naukriGroupOf(logo ?? null);
  if (group) return group;
  const held = byName.get(normalName(name));
  if (held) return held;
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || null;
}

/**
 * Where a Naukri record that Naukri sends elsewhere is applied (owner, 15 Dec: "the workday smartrecruiters fix"): a
 * Workday posting becomes the Workday job itself (jobsinblrWorkday.ts), another board we apply on is added as a company
 * board so the hourly ingest reads the job from the board; anything else is not ours. A Naukri copy that "applies on
 * Greenhouse" is never stored any more: the agent refuses those (runner.ts board_not_supported). Pure.
 */
export function outsideBoardOf(detail: JobsinblrDetail, applyBoards: readonly string[] = APPLY_BOARDS): { kind: "workday" } | { kind: "board"; source: SeedSource; slug: string } | null {
  const links = Array.isArray(detail.applyLinks) ? detail.applyLinks.flatMap((item) => (item && typeof item === "object" && typeof (item as { link?: unknown }).link === "string" ? [(item as { link: string }).link] : [])) : [];
  for (const link of links) {
    if (naukriJobId(link)) return null;
    if (applyBoards.includes("workday") && workdayPostingOf(link)) return { kind: "workday" };
    const board = boardFromUrl(link);
    if (board && board.source !== "workday" && applyBoards.includes(board.source)) return { kind: "board", ...board };
  }
  return null;
}

export type JobsinblrRun = {
  listed: number;
  failedPages: number;
  seen: number;
  old: number;
  read: number;
  gone: number;
  elsewhere: number;
  alreadyOurs: number;
  fresh: number;
  stored: SiteStoreResult;
  companies: number;
  /** Its Workday jobs (owner, 12 Dec; jobsinblrWorkday.ts), read from the same walk of the hubs. */
  workday: JobsinblrWorkdayRun | null;
  /** Its Hirist jobs (owner, 15 Dec; jobsinblrHirist.ts), from the same walk. */
  hirist: JobsinblrHiristRun | null;
  /** Naukri records that Naukri sends to a board we apply on (owner, 15 Dec): Workday postings, other boards' links. */
  outside: { workday: number; boards: Record<string, number>; added: number };
};

export async function ingestJobsinblrNaukri(options: { days?: number; write: boolean; log?: (line: string) => void; now?: Date }): Promise<JobsinblrRun> {
  const log = options.log ?? (() => {});
  const now = options.now ?? new Date();
  const days = options.days ?? JOBSINBLR_DEFAULT_DAYS;
  const { jobs: walked, failedPages } = await jobsinblrNaukriJobs(JOBSINBLR_CITIES, log, ["naukri", "workday", "hirist"]);
  const hub = walked.filter((job) => job.via === "naukri");
  const workdayHub = walked.filter((job) => job.via === "workday");
  const hiristHub = walked.filter((job) => job.via === "hirist");
  if (hub.length === 0) throw new Error(`jobsinblr listed no Naukri jobs (${failedPages} pages failed)`);

  const imported = new Set(
    (await db.$queryRaw<{ id: string }[]>`SELECT raw->>'jobsinblrId' AS id FROM "Job" WHERE source = 'naukri' AND raw->>'jobsinblrId' IS NOT NULL`).map((row) => row.id),
  );
  const plan = planJobsinblr(hub, imported, now.getTime(), days);
  log(`listed via Naukri: ${hub.length} (${failedPages} pages failed); ours already: ${plan.seen.length}; new in the last ${days} days: ${plan.todo.length}; new but older: ${plan.old}`);

  // Seen today: the unseen sweep keys on fetchedAt. Closed ones stay closed (an apply may have found them gone).
  if (options.write) {
    for (let i = 0; i < plan.seen.length; i += CHUNK) {
      await db.$executeRaw`UPDATE "Job" SET "fetchedAt" = ${now} WHERE source = 'naukri' AND "closedAt" IS NULL AND raw->>'jobsinblrId' = ANY(${plan.seen.slice(i, i + CHUNK)}::text[])`;
    }
  }

  const listings: SiteListing[] = [];
  const skipped = { gone: 0, elsewhere: 0 };
  // Sent to a board we apply on: Workday postings join the Workday import, the other boards' companies are checked.
  const toWorkday: JobsinblrHubJob[] = [];
  const boardSlugs = new Map<SeedSource, string[]>();
  for (let i = 0; i < plan.todo.length; i += LANES) {
    await Promise.all(
      plan.todo.slice(i, i + LANES).map(async (job) => {
        const detail = await jobsinblrDetail(job.id);
        const listing = detail ? listingOf(job.id, detail, () => null) : null;
        const outside = detail && !listing ? outsideBoardOf(detail) : null;
        if (!detail) skipped.gone += 1;
        else if (listing) listings.push(listing);
        else if (outside?.kind === "workday") toWorkday.push(job);
        else if (outside?.kind === "board") boardSlugs.set(outside.source, [...(boardSlugs.get(outside.source) ?? []), outside.slug]);
        else skipped.elsewhere += 1;
      }),
    );
    if (i > 0 && i % 1000 === 0) log(`read ${i}/${plan.todo.length}`);
  }

  // One company, one row, the same slug the reader uses.
  const byName = new Map((await db.company.findMany({ where: { source: "naukri" }, select: { slug: true, name: true } })).map((row) => [normalName(row.name), row.slug]));
  for (const job of listings) job.company.slug = companySlugOf(job.company.name, job.company.logoUrl, byName) ?? job.company.slug;
  const unique = [...new Map(listings.map((job) => [job.externalId, job])).values()];
  // Our reader's own find of the same Naukri job stays as the reader stored it.
  const ours = new Set<string>();
  for (let i = 0; i < unique.length; i += CHUNK) {
    const rows = await db.job.findMany({ where: { source: "naukri", externalId: { in: unique.slice(i, i + CHUNK).map((job) => job.externalId) } }, select: { externalId: true } });
    for (const row of rows) ours.add(row.externalId);
  }
  const fresh = unique.filter((job) => !ours.has(job.externalId));
  const onBoards = fresh.filter((job) => job.applyKind === "board").length;
  const boardCounts = Object.fromEntries([...boardSlugs].map(([source, slugs]) => [source, slugs.length]));
  log(`read ${plan.todo.length}: ${listings.length} on Naukri, ${toWorkday.length} on Workday, ${JSON.stringify(boardCounts)} on other boards (gone ${skipped.gone}, sent elsewhere or incomplete ${skipped.elsewhere}); already ours ${ours.size}; new ${fresh.length}${onBoards > 0 ? ` (${onBoards} on a board)` : ""}`);

  const stored: SiteStoreResult = { kept: 0, created: 0, updated: 0, createdEligible: 0, closed: 0, companies: 0 };
  let companies = 0;
  if (options.write) {
    const cutoff = now.getTime() - DEFAULT_INGEST_DAYS * DAY_MS;
    for (let i = 0; i < fresh.length; i += CHUNK) {
      const part = await storeSiteListings("naukri", fresh.slice(i, i + CHUNK), cutoff, now);
      for (const key of Object.keys(stored) as (keyof SiteStoreResult)[]) stored[key] += part[key];
    }
    companies = await writeCompanyStats(hub, byName, now);
    log(`stored: ${JSON.stringify(stored)}; companies updated: ${companies}`);
  }
  // The boards' companies Naukri sends applicants to: checked on the board's own API and added when they have an open
  // India job, as scripts/discover-jobsinblr.ts does; the hourly ingest then reads the job from the board.
  let added = 0;
  for (const [source, slugs] of boardSlugs) {
    const result = await verifySeeds(source, slugs, { limit: 5000, write: options.write, from: "list:jobsinblr", anyIndia: true, log, lanes: source === "workable" ? 1 : undefined }).catch((error: unknown) => {
      log(`outside ${source}: failed (${error instanceof Error ? error.message.slice(0, 160) : "error"})`);
      return null;
    });
    added += result ? (options.write ? result.added : result.passing) : 0;
  }
  // A Workday failure leaves the Naukri import standing: it is reported, never thrown.
  const workday = await ingestJobsinblrWorkday([...workdayHub, ...toWorkday], { days, write: options.write, log, now }).catch((error: unknown) => {
    log(`workday: failed (${error instanceof Error ? error.message.slice(0, 160) : "error"})`);
    return null;
  });
  // Hirist's the same way: a failure is reported, never thrown.
  const hirist = await ingestJobsinblrHirist(hiristHub, { days, write: options.write, log, now }).catch((error: unknown) => {
    log(`hirist: failed (${error instanceof Error ? error.message.slice(0, 160) : "error"})`);
    return null;
  });
  return { listed: hub.length, failedPages, seen: plan.seen.length, old: plan.old, read: plan.todo.length, gone: skipped.gone, elsewhere: skipped.elsewhere, alreadyOurs: ours.size, fresh: fresh.length, stored, companies, workday, hirist, outside: { workday: toWorkday.length, boards: boardCounts, added } };
}

/** Each company's numbers, as a board fetch leaves them: what jobsinblr lists for it today and its open India jobs. */
async function writeCompanyStats(hub: JobsinblrHubJob[], byName: ReadonlyMap<string, string>, now: Date) {
  const counts = new Map<string, { n: number; logo: string | null }>();
  for (const job of hub) {
    const slug = companySlugOf(job.company, job.companyLogo, byName);
    if (!slug) continue;
    const entry = counts.get(slug) ?? { n: 0, logo: null };
    entry.n += 1;
    if (!entry.logo && job.companyLogo && /^https:\/\//i.test(job.companyLogo)) entry.logo = job.companyLogo;
    counts.set(slug, entry);
  }
  const rows = [...counts.entries()];
  let updated = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    updated += await db.$executeRaw`
      UPDATE "Company" AS c SET
        "lastFetchedAt" = ${now}, "lastFetchCount" = v.n, "lastIndiaAt" = ${now}, "emptySince" = NULL, "lastError" = NULL,
        "logoUrl" = coalesce(c."logoUrl", v.logo),
        "indiaOpen" = (SELECT count(*)::int FROM "Job" j WHERE j."companyId" = c.id AND j."closedAt" IS NULL AND j.eligibility IN ('india', 'remote_india'))
      FROM unnest(${part.map(([slug]) => slug)}::text[], ${part.map(([, v]) => v.n)}::int[], ${part.map(([, v]) => v.logo)}::text[]) AS v(slug, n, logo)
      WHERE c.source = 'naukri' AND c.slug = v.slug`;
  }
  return updated;
}
