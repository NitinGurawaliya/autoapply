/**
 * LinkedIn Easy Apply jobs from LinkedIn's public, signed-out job search (L5, docs/linkedin/TDD.md 10; owner, 19 Dec: "go
 * with linkedin public search"). The shared reader (apply/sites/reader.ts) opens the search's own page in its signed-out
 * window and hands the HTML here. Pure: HTML in, SiteListing out, no browser, no account.
 *
 *   search  /jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=..&location=India&f_AL=true&f_TPR=r<seconds>&f_E=..&start=N
 *           ten cards a page (`<li>` with `data-entity-urn="urn:li:jobPosting:<id>"`). `f_AL=true` is LinkedIn's own
 *           "Easy Apply" filter, so every card is an Easy Apply job: the public job page does not say so itself.
 *   job     /jobs-guest/jobs/api/jobPosting/<id>: title, company, place, posted time, level and the whole description.
 * Shapes as read on 19 Dec (one search, one job page, signed out).
 */
import { plainText } from "../normalize";
import { TRACK_SEARCH } from "./naukri";
import type { SearchPage, SiteListing, SiteSearch } from "./siteListing";

export const LINKEDIN_PUBLIC_ORIGIN = "https://www.linkedin.com";
export const LINKEDIN_GUEST_SEARCH_PATH = "/jobs-guest/jobs/api/seeMoreJobPostings/search";
export const LINKEDIN_GUEST_JOB_PATH = "/jobs-guest/jobs/api/jobPosting/";
/** India, as LinkedIn's search names it (its geoId). */
const INDIA = "102713980";
/** Cards on a full search page. */
export const LINKEDIN_GUEST_PAGE = 10;

/**
 * LinkedIn's experience levels for a candidate's years (its `f_E`: 1 internship, 2 entry, 3 associate, 4 mid-senior,
 * 5 director, 6 executive). A level either side, never internship, director or executive.
 */
export function linkedinLevels(years: number | null) {
  if (years == null) return [2, 3, 4];
  if (years <= 1) return [2];
  if (years <= 3) return [2, 3];
  if (years <= 7) return [3, 4];
  return [4];
}

/** The public search page for a search: Easy Apply only, India, newest first, posted within `jobAge` days. */
export function guestSearchUrl(search: SiteSearch, page: number, jobAge: number) {
  const query = new URLSearchParams({
    keywords: search.keyword.trim(),
    location: "India",
    geoId: INDIA,
    f_AL: "true",
    f_TPR: `r${Math.round(Math.max(1, jobAge) * 86_400)}`,
    f_E: linkedinLevels(search.experience).join(","),
    sortBy: "DD",
    start: String(Math.max(0, page - 1) * LINKEDIN_GUEST_PAGE),
  });
  return `${LINKEDIN_PUBLIC_ORIGIN}${LINKEDIN_GUEST_SEARCH_PATH}?${query.toString()}`;
}

export function guestJobUrl(jobId: string) {
  return `${LINKEDIN_PUBLIC_ORIGIN}${LINKEDIN_GUEST_JOB_PATH}${jobId}`;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", nbsp: " " };
function decode(value: string) {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+|#39);/gi, (all, name: string) => {
    if (ENTITIES[name.toLowerCase()] !== undefined) return ENTITIES[name.toLowerCase()];
    if (name.startsWith("#x")) return String.fromCodePoint(parseInt(name.slice(2), 16));
    if (name.startsWith("#")) return String.fromCodePoint(Number(name.slice(1)));
    return all;
  });
}
/** The text of the first element with this class (its tags dropped). */
function textOfClass(html: string, className: string) {
  const match = new RegExp(`class="[^"]*\\b${className}\\b[^"]*"[^>]*>([\\s\\S]*?)<\\/(?:a|h[1-6]|span|div|time|p)>`, "i").exec(html);
  return match ? decode(match[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() : "";
}

function slugOf(handle: string, name: string, jobId: string) {
  return (handle || name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || `linkedin-${jobId}`;
}

/** One search page's cards. A card without an id, title or company is counted as skipped. */
export function parseGuestSearch(json: unknown): SearchPage {
  const html = typeof (json as { html?: unknown } | null)?.html === "string" ? (json as { html: string }).html : "";
  const listings: SiteListing[] = [];
  let skipped = 0;
  const seen = new Set<string>();
  for (const part of html.split(/<li\b/i).slice(1)) {
    const jobId = /urn:li:jobPosting:(\d{6,14})/.exec(part)?.[1];
    const title = textOfClass(part, "base-search-card__title");
    const name = textOfClass(part, "base-search-card__subtitle");
    if (!jobId || !title || !name) {
      if (/base-card|job-search-card/.test(part)) skipped += 1;
      continue;
    }
    if (seen.has(jobId)) continue;
    seen.add(jobId);
    const location = textOfClass(part, "job-search-card__location") || "India";
    const handle = /linkedin\.com\/company\/([^/?"#]+)/i.exec(part)?.[1] ?? "";
    const date = /<time[^>]*datetime="(\d{4}-\d{2}-\d{2})"/i.exec(part)?.[1];
    const logo = /data-delayed-url="(https:\/\/media\.licdn\.com\/[^"]+)"/i.exec(part)?.[1];
    const remote = /\bremote\b/i.test(location);
    listings.push({
      externalId: jobId,
      title,
      location,
      // The card has no description: the job page (withGuestDetail) brings it for a job worth showing.
      description: "",
      applyUrl: `${LINKEDIN_PUBLIC_ORIGIN}/jobs/view/${jobId}/`,
      postedAt: date ? new Date(`${date}T00:00:00Z`) : new Date(),
      isRemote: remote,
      offices: [location],
      raw: { detailed: false, via: "linkedin_public_search", easyApply: true },
      applyKind: "site",
      applyVia: null,
      company: { slug: slugOf(handle, name, jobId), name, logoUrl: logo ? decode(logo) : null },
    });
  }
  return { total: null, listings, skipped };
}

/** "6 hours ago", "3 days ago", "1 week ago" as a time before `now`; null when not read. */
export function postedAgo(text: string, now = new Date()) {
  const match = /(\d+)\s*(minute|hour|day|week|month)s?\s+ago/i.exec(text);
  if (!match) return null;
  const unit = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 }[match[2].toLowerCase() as "minute"];
  return new Date(now.getTime() - Number(match[1]) * unit);
}

/** The public job page added to a card: the whole description, its level and employment, and the posted time. */
export function withGuestDetail(listing: SiteListing, json: unknown, now = new Date()): SiteListing {
  const html = typeof (json as { html?: unknown } | null)?.html === "string" ? (json as { html: string }).html : "";
  const body = /class="[^"]*show-more-less-html__markup[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<button/i.exec(html)?.[1] ?? /class="[^"]*show-more-less-html__markup[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(html)?.[1] ?? "";
  const description = plainText(decode(body));
  if (!description) return listing;
  const criteria: Record<string, string> = {};
  for (const item of html.matchAll(/description__job-criteria-subheader[^>]*>([\s\S]*?)<\/h3>[\s\S]*?description__job-criteria-text[^>]*>([\s\S]*?)<\/span>/gi)) {
    criteria[decode(item[1].replace(/<[^>]+>/g, "")).trim().toLowerCase()] = decode(item[2].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
  }
  const level = criteria["seniority level"] ?? "";
  const employment = criteria["employment type"] ?? "";
  const posted = postedAgo(textOfClass(html, "posted-time-ago__text"), now);
  return {
    ...listing,
    description: [description, level ? `LinkedIn lists this as ${level}.` : ""].filter(Boolean).join("\n\n"),
    postedAt: posted && Math.abs(posted.getTime() - listing.postedAt.getTime()) < 2 * 86_400_000 ? posted : listing.postedAt,
    raw: { ...listing.raw, detailed: true, experience: level || null, employment: employment || null },
  };
}

// LinkedIn's own wording beside a track's phrase: its AI roles are mostly titled "AI Engineer" (19 Dec, the public search).
const LINKEDIN_EXTRA: Record<string, string[]> = { ml_ai: ["ai engineer"] };

/** A user's LinkedIn searches: their tracks' phrases, then their current title; the years pick LinkedIn's levels. */
export function planLinkedinSearches(input: { tracks: string[]; currentTitle: string | null; city: string | null; yearsExperience: number | null }, limit: number): SiteSearch[] {
  const keywords: string[] = [];
  for (const track of input.tracks) {
    for (const phrase of [TRACK_SEARCH[track], ...(LINKEDIN_EXTRA[track] ?? [])]) if (phrase && !keywords.includes(phrase)) keywords.push(phrase);
  }
  const title = input.currentTitle?.trim().toLowerCase().replace(/[^a-z0-9+#. ]+/g, " ").replace(/\s+/g, " ").trim();
  if (title && title.length <= 60 && !keywords.includes(title)) keywords.push(title);
  if (keywords.length === 0) keywords.push(TRACK_SEARCH.software);
  const experience = input.yearsExperience != null && Number.isFinite(input.yearsExperience) ? Math.max(0, Math.round(input.yearsExperience)) : null;
  return keywords.slice(0, Math.max(0, limit)).map((keyword) => ({ keyword, location: null, experience }));
}
