/**
 * jobsinblr.in's Workday jobs (owner, 12 Dec: "take workday jobs too from jobsinblr … we don't need to run them from
 * the stealthy Chrome"). Workday refuses this server's reads of many career sites (Cloudflare, since 17 Nov), so the
 * board ingest reads those through the stealthy Chrome on a computer with a screen; jobsinblr already lists them. A job
 * jobsinblr lists "via workday" carries its Workday address, which names the company's career site (`tenant.wdN/site`,
 * our Workday Company slug) and the posting; it is stored as that Workday company's job under the same id the board
 * ingest gives it (`tenant:<last path part>`), so the two never make a second row, and the agent applies on Workday as
 * for any Workday job.
 *
 * - New only, as for Naukri: a job is read when no Workday job of ours carries its jobsinblr id and it was posted in the
 *   last `days`. One we already hold from the board is stamped with the jobsinblr id, so it is not read again.
 * - A career site we do not read yet is added (`addedBy` "jobsinblr"); the board ingest reads it from then on.
 * - Nothing is closed here: the board ingest closes a job its career site no longer lists (ingest.ts markClosed).
 */
import { db } from "@/lib/db";
import { asDate, plainText, type FetchedJob } from "./normalize";
import { jobsinblrDetail, type JobsinblrDetail, type JobsinblrHubJob } from "./fetchers/jobsinblrNaukri";
import { storedFromBoard, storeJobs } from "./ingest";
import { planJobsinblr } from "./jobsinblrIngest";

const LANES = 4;
const CHUNK = 5000;

export type WorkdayPosting = { slug: string; tenant: string; externalId: string; externalPath: string; applyUrl: string };

/**
 * A Workday posting from its address: `<tenant>.wdN.myworkdayjobs.com/[en-US/]<site>/job/…` or Workday's other form,
 * `wdN.myworkdaysite.com/[en-US/]recruiting/<tenant>/<site>/job/…`. Null for anything else. Pure.
 */
export function workdayPostingOf(link: string): WorkdayPosting | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean);
  const rest = /^[a-z]{2}-[a-z]{2}$/i.test(parts[0] ?? "") ? parts.slice(1) : parts;
  let tenant: string | null = null;
  let wd: string | null = null;
  let site: string | null = null;
  let after: string[] = [];
  const jobs = host.match(/^([a-z0-9-]+)\.(wd\d{1,3})\.myworkdayjobs\.com$/);
  const other = host.match(/^(wd\d{1,3})\.myworkdaysite\.com$/);
  if (jobs) {
    [tenant, wd, site, after] = [jobs[1], jobs[2], rest[0] ?? null, rest.slice(1)];
  } else if (other && rest[0] === "recruiting") {
    [tenant, wd, site, after] = [(rest[1] ?? "").toLowerCase() || null, other[1], rest[2] ?? null, rest.slice(3)];
  }
  if (!tenant || !wd || !site || !/^[A-Za-z0-9_-]+$/.test(site) || after[0] !== "job" || after.length < 2) return null;
  const externalPath = `/${after.map((part) => decodeURIComponent(part)).join("/")}`;
  const last = after[after.length - 1];
  return {
    slug: `${tenant}.${wd}/${site}`,
    tenant,
    externalId: `${tenant}:${decodeURIComponent(last)}`,
    externalPath,
    applyUrl: `https://${tenant}.${wd}.myworkdayjobs.com/${site}/${after.join("/")}`,
  };
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** The posting, and the FetchedJob the board ingest would store for it, from jobsinblr's record. Pure. */
export function workdayJobOf(id: string, detail: JobsinblrDetail): { posting: WorkdayPosting; job: FetchedJob; company: string } | null {
  if (detail.softDeleted === true) return null;
  const title = text(detail.title);
  const postedAt = asDate(text(detail.metadataPostedAt));
  const links = Array.isArray(detail.applyLinks) ? detail.applyLinks.flatMap((item) => (item && typeof item === "object" && typeof (item as { link?: unknown }).link === "string" ? [(item as { link: string }).link] : [])) : [];
  const posting = links.map(workdayPostingOf).find((found): found is WorkdayPosting => found !== null);
  const company = text((detail.company && typeof detail.company === "object" ? (detail.company as Record<string, unknown>).name : "") ?? "");
  if (!title || !postedAt || !posting || !company) return null;
  const places = Array.isArray(detail.locations) ? (detail.locations as Array<Record<string, unknown>>) : [];
  const cities = [...new Set(places.map((place) => text(place.city)).filter(Boolean))];
  const offices = places.map((place) => [text(place.city), text(place.state), text(place.country) || "India"].filter(Boolean).join(", ")).filter(Boolean);
  const description = plainText(text(detail.description));
  // jobsinblr writes "India" beside every remote job, a US one too ("Plasma Sales Specialist - WI, IL", 18 Dec), and gives
  // some jobs no place. For those the posting's own address says where ("/job/Bengaluru-India/…"), else its description
  // (tagging.ts): one that names neither India nor a place is left out.
  const remote = text(detail.workMode) === "remote" || cities.some((city) => /^remote$/i.test(city));
  const parts = posting.externalPath.split("/").filter(Boolean);
  const where = parts.length > 2 ? parts[1].replace(/[-_]+/g, " ").trim() : "";
  const placed = cities.filter((city) => !/^remote$/i.test(city));
  return {
    posting,
    company,
    job: {
      externalId: posting.externalId,
      title,
      location: placed.join(", ") || [remote ? "Remote" : "", where].filter(Boolean).join(", ") || "Not stated",
      description,
      applyUrl: posting.applyUrl,
      postedAt,
      isRemote: remote,
      offices: placed.length > 0 ? offices : [],
      raw: { externalPath: posting.externalPath, jobsinblrId: id, via: "jobsinblr" },
    },
  };
}

export type JobsinblrWorkdayRun = { listed: number; seen: number; old: number; read: number; unusable: number; heldFromBoard: number; fresh: number; created: number; companiesAdded: number };

export async function ingestJobsinblrWorkday(hub: JobsinblrHubJob[], options: { days: number; write: boolean; log?: (line: string) => void; now?: Date }): Promise<JobsinblrWorkdayRun> {
  const log = options.log ?? (() => {});
  const now = options.now ?? new Date();
  const imported = new Set(
    (await db.$queryRaw<{ id: string }[]>`SELECT raw->>'jobsinblrId' AS id FROM "Job" WHERE source = 'workday' AND raw->>'jobsinblrId' IS NOT NULL`).map((row) => row.id),
  );
  const plan = planJobsinblr(hub, imported, now.getTime(), options.days);
  log(`listed via Workday: ${hub.length}; read before: ${plan.seen.length}; new in the last ${options.days} days: ${plan.todo.length}; older: ${plan.old}`);

  const found: Array<{ id: string; posting: WorkdayPosting; job: FetchedJob; company: string }> = [];
  let unusable = 0;
  for (let i = 0; i < plan.todo.length; i += LANES) {
    await Promise.all(
      plan.todo.slice(i, i + LANES).map(async (item) => {
        const detail = await jobsinblrDetail(item.id);
        const made = detail ? workdayJobOf(item.id, detail) : null;
        if (made) found.push({ id: item.id, ...made });
        else unusable += 1;
      }),
    );
    if (i > 0 && i % 1000 === 0) log(`workday read ${i}/${plan.todo.length}`);
  }

  // Ours already from the board: stamped with the jobsinblr id so the next run does not read them again.
  const held = new Set<string>();
  for (let i = 0; i < found.length; i += CHUNK) {
    const rows = await db.job.findMany({ where: { source: "workday", externalId: { in: found.slice(i, i + CHUNK).map((item) => item.job.externalId) } }, select: { externalId: true } });
    for (const row of rows) held.add(row.externalId);
  }
  const fresh = [...new Map(found.filter((item) => !held.has(item.job.externalId) && storedFromBoard("workday", item.job)).map((item) => [item.job.externalId, item])).values()];
  log(`workday: ${found.length} read (${unusable} without a Workday posting), ${held.size} ours from the board, ${fresh.length} new India jobs`);

  let created = 0;
  let companiesAdded = 0;
  if (options.write) {
    const stamps = found.filter((item) => held.has(item.job.externalId)).map((item) => ({ e: item.job.externalId, j: item.id }));
    for (let i = 0; i < stamps.length; i += CHUNK) {
      await db.$executeRaw`
        UPDATE "Job" AS j SET raw = coalesce(j.raw, '{}'::jsonb) || jsonb_build_object('jobsinblrId', v.j)
        FROM jsonb_to_recordset(${JSON.stringify(stamps.slice(i, i + CHUNK))}::jsonb) AS v(e text, j text)
        WHERE j.source = 'workday' AND j."externalId" = v.e`;
    }
    const bySlug = new Map<string, typeof fresh>();
    for (const item of fresh) bySlug.set(item.posting.slug, [...(bySlug.get(item.posting.slug) ?? []), item]);
    const slugs = [...bySlug.keys()];
    const known = new Map((await db.$queryRaw<{ id: string; slug: string }[]>`SELECT id, slug FROM "Company" WHERE source = 'workday' AND lower(slug) = ANY(${slugs.map((slug) => slug.toLowerCase())}::text[])`).map((row) => [row.slug.toLowerCase(), row.id]));
    for (const [slug, items] of bySlug) {
      let companyId = known.get(slug.toLowerCase());
      if (!companyId) {
        const row = await db.company.upsert({ where: { source_slug: { source: "workday", slug } }, create: { source: "workday", slug, name: items[0].company, addedBy: "jobsinblr" }, update: {}, select: { id: true } });
        companyId = row.id;
        companiesAdded += 1;
      }
      const written = await storeJobs({ id: companyId, source: "workday" }, items.map((item) => item.job));
      created += written.created;
    }
    log(`workday stored: ${created} new jobs, ${companiesAdded} career sites added, ${stamps.length} board jobs stamped`);
  }
  return { listed: hub.length, seen: plan.seen.length, old: plan.old, read: plan.todo.length, unusable, heldFromBoard: held.size, fresh: fresh.length, created, companiesAdded };
}
