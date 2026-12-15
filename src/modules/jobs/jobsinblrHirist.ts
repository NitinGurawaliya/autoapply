/**
 * jobsinblr.in's Hirist jobs (owner, 15 Dec: "get the hirist jobs from jobsinblr along with naukri … make sure they get
 * all the jobs"). Our own Hirist reader is the other source; jobsinblr lists about 1,300 Hirist jobs over its hubs' two
 * weeks. A job jobsinblr lists "via hirist" carries Hirist's own job address (`hirist.tech/j/<slug>-<id>`); it is stored
 * as the Hirist job with that id, the row the reader would write, so the two never make a second row, and the agent
 * applies on Hirist as for any Hirist job (runner.ts runHiristDirect, by that id).
 *
 * - New only, as for Naukri: a job is read when no Hirist job of ours carries its jobsinblr id and it was posted in the
 *   last `days`. One the reader already stored keeps the reader's row; it is stamped with the jobsinblr id and seen now.
 * - Seen: one we hold that the list still shows is stamped `fetchedAt` now (storeSiteListings' unseen sweep).
 * - jobsinblr's record has the full description, which the reader's search pages do not.
 */
import { db } from "@/lib/db";
import { normalName } from "./discovery";
import { companySlug, jobUrl } from "./fetchers/hirist";
import { jobsinblrDetail, type JobsinblrDetail, type JobsinblrHubJob } from "./fetchers/jobsinblrNaukri";
import type { SiteListing } from "./fetchers/siteListing";
import { DEFAULT_INGEST_DAYS, storeSiteListings, type SiteStoreResult } from "./ingest";
import { planJobsinblr } from "./jobsinblrIngest";
import { asDate, plainText } from "./normalize";

const DAY_MS = 24 * 60 * 60 * 1000;
const LANES = 4;
const CHUNK = 5000;

/** Hirist's job id from its job address (`https://www.hirist.tech/j/<slug>-<id>`), or null. Pure. */
export function hiristJobId(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !/^(www\.)?hirist\.tech$/i.test(url.hostname)) return null;
  return /^\/j\/(?:[^/]*-)?(\d{4,})\/?$/.exec(url.pathname)?.[1] ?? null;
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);

/**
 * The Hirist listing from jobsinblr's record, or null when it has no Hirist address (then it is not Hirist's own apply),
 * is deleted or incomplete. `heldSlugs` maps a company name we hold on Hirist to its slug (Hirist's company id). Pure.
 */
export function hiristListingOf(id: string, detail: JobsinblrDetail, heldSlugs: ReadonlyMap<string, string>): SiteListing | null {
  if (detail.softDeleted === true) return null;
  const title = text(detail.title);
  const postedAt = asDate(text(detail.metadataPostedAt));
  const links = Array.isArray(detail.applyLinks) ? detail.applyLinks.flatMap((item) => (item && typeof item === "object" && typeof (item as { link?: unknown }).link === "string" ? [(item as { link: string }).link] : [])) : [];
  const hirist = links.map((link) => ({ link, jobId: hiristJobId(link) })).find((item) => item.jobId);
  if (!title || !postedAt || !hirist?.jobId) return null;
  const company = (detail.company && typeof detail.company === "object" ? detail.company : {}) as Record<string, unknown>;
  const companyName = text(company.name);
  if (!companyName) return null;
  const logo = /^https:\/\//i.test(text(company.logo)) ? text(company.logo) : null;
  const skills = Array.isArray(detail.skillLabels) ? detail.skillLabels.map(text).filter(Boolean) : [];
  const places = Array.isArray(detail.locations) ? (detail.locations as Array<Record<string, unknown>>) : [];
  const cities = [...new Set(places.map((place) => text(place.city)).filter(Boolean))];
  const offices = places.map((place) => [text(place.city), text(place.state), text(place.country) || "India"].filter(Boolean).join(", ")).filter(Boolean);
  const min = num(detail.minExperience);
  const max = num(detail.maxExperience);
  // Worded as the reader words it, so tagging.ts requiredYears reads the lower bound.
  const experience = min === null ? "" : max !== null && max > min ? `Hirist lists ${min}-${max} years of experience.` : `Hirist lists ${min} years of experience.`;
  const own = jobUrl({ id: hirist.jobId, title, companyName, jobDetailUrl: new URL(hirist.link).pathname });
  return {
    externalId: hirist.jobId,
    title,
    location: cities.join(", ") || offices[0] || "India",
    description: [plainText(text(detail.description)), skills.length > 0 ? `Key skills: ${skills.join(", ")}` : "", experience].filter(Boolean).join("\n\n"),
    applyUrl: own,
    postedAt,
    isRemote: text(detail.workMode) === "remote",
    offices,
    raw: {
      jobId: hirist.jobId,
      jobUrl: own,
      applyUrl: null,
      experience: min !== null ? `${min}-${max ?? min} years` : null,
      skills,
      jobsinblrId: id,
      via: "jobsinblr",
    },
    applyKind: "site",
    applyVia: null,
    company: { slug: heldSlugs.get(normalName(companyName)) ?? (companySlug(null, companyName) || `jib-${id}`), name: companyName, logoUrl: logo },
  };
}

export type JobsinblrHiristRun = { listed: number; seen: number; old: number; read: number; gone: number; elsewhere: number; alreadyOurs: number; fresh: number; stored: SiteStoreResult };

/** Reads and stores the Hirist jobs of one walk of the hubs (jobsinblrIngest.ts walks them once for every site). */
export async function ingestJobsinblrHirist(hub: JobsinblrHubJob[], options: { days: number; write: boolean; log: (line: string) => void; now: Date }): Promise<JobsinblrHiristRun> {
  const { days, write, log, now } = options;
  const imported = new Set(
    (await db.$queryRaw<{ id: string }[]>`SELECT raw->>'jobsinblrId' AS id FROM "Job" WHERE source = 'hirist' AND raw->>'jobsinblrId' IS NOT NULL`).map((row) => row.id),
  );
  const plan = planJobsinblr(hub, imported, now.getTime(), days);
  log(`hirist: listed ${hub.length}; ours already ${plan.seen.length}; new in the last ${days} days ${plan.todo.length}; new but older ${plan.old}`);
  if (write) {
    for (let i = 0; i < plan.seen.length; i += CHUNK) {
      await db.$executeRaw`UPDATE "Job" SET "fetchedAt" = ${now} WHERE source = 'hirist' AND "closedAt" IS NULL AND raw->>'jobsinblrId' = ANY(${plan.seen.slice(i, i + CHUNK)}::text[])`;
    }
  }

  const heldSlugs = new Map((await db.company.findMany({ where: { source: "hirist" }, select: { slug: true, name: true } })).map((row) => [normalName(row.name), row.slug]));
  const listings: SiteListing[] = [];
  const skipped = { gone: 0, elsewhere: 0 };
  for (let i = 0; i < plan.todo.length; i += LANES) {
    await Promise.all(
      plan.todo.slice(i, i + LANES).map(async (job) => {
        const detail = await jobsinblrDetail(job.id);
        const listing = detail ? hiristListingOf(job.id, detail, heldSlugs) : null;
        if (!detail) skipped.gone += 1;
        else if (!listing) skipped.elsewhere += 1;
        else listings.push(listing);
      }),
    );
  }
  const unique = [...new Map(listings.map((job) => [job.externalId, job])).values()];
  // The reader's own row of the same job stays as the reader wrote it; it only learns its jobsinblr id and is seen now.
  const jobsinblrIdOf = new Map(unique.map((job) => [job.externalId, String((job.raw as { jobsinblrId: string }).jobsinblrId)]));
  const ours = new Map<string, string>();
  for (let i = 0; i < unique.length; i += CHUNK) {
    const rows = await db.job.findMany({ where: { source: "hirist", externalId: { in: unique.slice(i, i + CHUNK).map((job) => job.externalId) } }, select: { externalId: true } });
    for (const row of rows) ours.set(row.externalId, jobsinblrIdOf.get(row.externalId) ?? "");
  }
  const fresh = unique.filter((job) => !ours.has(job.externalId));
  log(`hirist: read ${plan.todo.length}: ${listings.length} listings (gone ${skipped.gone}, not on Hirist or incomplete ${skipped.elsewhere}); already ours ${ours.size}; new ${fresh.length}`);

  const stored: SiteStoreResult = { kept: 0, created: 0, updated: 0, createdEligible: 0, closed: 0, companies: 0 };
  if (write) {
    for (const [externalId, jobsinblrId] of ours) {
      await db.$executeRaw`UPDATE "Job" SET raw = coalesce(raw, '{}'::jsonb) || jsonb_build_object('jobsinblrId', ${jobsinblrId}::text), "fetchedAt" = ${now} WHERE source = 'hirist' AND "externalId" = ${externalId} AND "closedAt" IS NULL`;
    }
    const cutoff = now.getTime() - DEFAULT_INGEST_DAYS * DAY_MS;
    for (let i = 0; i < fresh.length; i += CHUNK) {
      const part = await storeSiteListings("hirist", fresh.slice(i, i + CHUNK), cutoff, now);
      for (const key of Object.keys(stored) as (keyof SiteStoreResult)[]) stored[key] += part[key];
    }
    log(`hirist: stored ${JSON.stringify(stored)}`);
  }
  return { listed: hub.length, seen: plan.seen.length, old: plan.old, read: plan.todo.length, gone: skipped.gone, elsewhere: skipped.elsewhere, alreadyOurs: ours.size, fresh: fresh.length, stored };
}
