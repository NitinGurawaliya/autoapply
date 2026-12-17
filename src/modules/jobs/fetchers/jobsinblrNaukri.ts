/**
 * Naukri jobs from jobsinblr.in's API (owner, 9 Dec: a friend's site, its owner permits it; ARCHITECTURE 6.20). Each
 * job jobsinblr lists "via naukri" becomes the same SiteListing our own Naukri reader makes (fetchers/naukri.ts), so it
 * is stored by storeSiteListings and applied to by the Naukri adapter on the user's own account, like any Naukri job:
 * a Naukri page (the portal's own Apply) or, when Naukri sends the applicant to a board we apply on, that board's
 * address (applyVia). A job sent anywhere else is not stored, as on our reader.
 */
import { asDate, plainText } from "../normalize";
import { NAUKRI_ORIGIN } from "./naukri";
import type { SiteListing } from "./siteListing";

const BASE = "https://jobsinblr.in/api/v1/jobs";

export type JobsinblrHubJob = { id: string; title: string; company: string; companyLogo?: string | null; via: string | null; postedAt: string };

type DetailKey = "title" | "description" | "applyLinks" | "isExternal" | "minExperience" | "maxExperience" | "metadataPostedAt" | "skillLabels" | "locations" | "company" | "workMode" | "softDeleted";
export type JobsinblrDetail = { [K in DetailKey]?: unknown };

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const num = (value: unknown) => (value === null || value === undefined || value === "" ? null : Number.isFinite(Number(value)) ? Number(value) : null);

/** The Naukri job id at the end of a job page address ("…-0-to-3-years-081226055776"). */
export function naukriJobId(link: string): string | null {
  try {
    const url = new URL(link);
    if (url.hostname.toLowerCase() !== "www.naukri.com" || !url.pathname.startsWith("/job-listings-")) return null;
    return url.pathname.match(/-(\d{9,})\/?$/)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Naukri's company group from its logo address (img.naukimg.com/logo_images/groups/v1/<group>.gif): our reader's slug. */
export function naukriGroupOf(logo: string | null): string | null {
  return logo?.match(/logo_images\/groups\/v\d+\/(?:mobile\/)?(\d+)\./)?.[1] ?? null;
}

function years(min: number | null, max: number | null) {
  if (min === null) return "";
  return max !== null && max > min ? `Naukri lists ${min}-${max} years of experience.` : `Naukri lists ${min} years of experience.`;
}

/**
 * The listing for one jobsinblr job, or null when it is not one we may store (no Naukri page and no board of ours, a
 * deleted job, no title or date). `boardOfHost` names the board we apply on for a form host (boards.ts).
 */
export function listingOf(id: string, detail: JobsinblrDetail, boardOfHost: (host: string) => string | null): SiteListing | null {
  if (detail.softDeleted === true) return null;
  const title = text(detail.title);
  const postedAt = asDate(text(detail.metadataPostedAt));
  const links = Array.isArray(detail.applyLinks) ? detail.applyLinks.flatMap((item) => (item && typeof item === "object" && typeof (item as { link?: unknown }).link === "string" ? [(item as { link: string }).link] : [])) : [];
  if (!title || !postedAt || links.length === 0) return null;
  const naukri = links.map((link) => ({ link, jobId: naukriJobId(link) })).find((item) => item.jobId);
  let applyKind: SiteListing["applyKind"] = "site";
  let applyVia: string | null = null;
  let applyUrl: string;
  let externalId: string;
  let jdURL: string | null = null;
  if (naukri?.jobId) {
    const url = new URL(naukri.link);
    jdURL = url.pathname;
    applyUrl = `${NAUKRI_ORIGIN}${url.pathname}`;
    externalId = naukri.jobId;
  } else {
    // Naukri sends this one to the company's own form: kept only when that form is a board we apply on.
    let url: URL;
    try {
      url = new URL(links[0]);
    } catch {
      return null;
    }
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const board = boardOfHost(url.hostname.toLowerCase());
    if (!board) return null;
    applyKind = "board";
    applyVia = board;
    applyUrl = url.toString();
    externalId = `jib-${id}`;
  }
  const skills = Array.isArray(detail.skillLabels) ? detail.skillLabels.map(text).filter(Boolean) : [];
  const places = Array.isArray(detail.locations) ? (detail.locations as Array<Record<string, unknown>>) : [];
  const cities = [...new Set(places.map((place) => text(place.city)).filter(Boolean))];
  const offices = places.map((place) => [text(place.city), text(place.state), text(place.country) || "India"].filter(Boolean).join(", ")).filter(Boolean);
  const min = num(detail.minExperience);
  const max = num(detail.maxExperience);
  const body = plainText(text(detail.description));
  const company = (detail.company && typeof detail.company === "object" ? detail.company : {}) as Record<string, unknown>;
  const name = text(company.name);
  if (!name) return null;
  const logo = /^https:\/\//i.test(text(company.logo)) ? text(company.logo) : null;
  const slug = naukriGroupOf(logo) ?? (name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || `jib-${text(company.id)}`);
  const description = [body, skills.length > 0 ? `Key skills: ${skills.join(", ")}` : "", years(min, max)].filter(Boolean).join("\n\n");
  return {
    externalId,
    title,
    location: cities.join(", ") || offices[0] || "India",
    description,
    applyUrl,
    postedAt,
    isRemote: text(detail.workMode) === "remote",
    offices,
    raw: {
      jobsinblrId: id,
      jdURL,
      detailed: true,
      // A walk-in takes "I am interested", not an application (match.ts keeps them out of the feed).
      walkinJob: /\bwalk[\s-]?in\b/i.test(title) || null,
      experience: min !== null ? `${min}-${max ?? min} Yrs` : null,
      tagsAndSkills: skills.join(",") || null,
      via: "jobsinblr",
    },
    applyKind,
    applyVia,
    company: { slug, name, logoUrl: logo },
  };
}

async function getJson<T>(url: string): Promise<T | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { headers: { accept: "application/json", "user-agent": "Mozilla/5.0" } });
      if (response.status === 404 || response.status === 410) return null;
      if (response.ok) return (await response.json()) as T;
    } catch {
      // retried below
    }
    await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
  }
  return null;
}

/** One job's full record from the API, or null. */
export async function jobsinblrDetail(id: string): Promise<JobsinblrDetail | null> {
  const found = await getJson<{ job?: JobsinblrDetail } & JobsinblrDetail>(`${BASE}/${encodeURIComponent(id)}/public`);
  return found ? (found.job ?? found) : null;
}

/**
 * Every job on these hubs (slugSources/jobsinblr.ts JOBSINBLR_HUBS) that came through Naukri, once each. The hubs list only the last two weeks or so of
 * postings (11 Dec: 10,217 a week old, 18,520 two weeks, none older), so a job missing here has aged out of the list,
 * not closed. `failedPages` counts the pages that did not load after three tries.
 */
export async function jobsinblrNaukriJobs(hubs: readonly string[], log: (line: string) => void = () => {}, vias: readonly string[] = ["naukri"]): Promise<{ jobs: JobsinblrHubJob[]; failedPages: number }> {
  const found = new Map<string, JobsinblrHubJob>();
  let failedPages = 0;
  type Page = { pages: number; total: number; jobs: JobsinblrHubJob[] };
  const take = (page: Page | null) => {
    if (!page) failedPages += 1;
    for (const job of page?.jobs ?? []) if (job.via && vias.includes(job.via) && !found.has(job.id)) found.set(job.id, job);
  };
  for (const hub of hubs) {
    const first = await getJson<Page>(`${BASE}/hubs/${hub}/jobs?page=1&limit=100`);
    if (!first) {
      failedPages += 1;
      log(`jobsinblr naukri: ${hub} did not load`);
      continue;
    }
    take(first);
    for (let page = 2; page <= first.pages; page += 4) {
      const numbers = [page, page + 1, page + 2, page + 3].filter((n) => n <= first.pages);
      (await Promise.all(numbers.map((n) => getJson<Page>(`${BASE}/hubs/${hub}/jobs?page=${n}&limit=100`)))).forEach(take);
    }
    log(`jobsinblr: ${hub} ${first.total} jobs, ${found.size} via ${vias.join(" or ")} so far`);
  }
  return { jobs: [...found.values()], failedPages };
}
