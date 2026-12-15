/**
 * Foundit jobs from jobsinblr.in's API (owner, 15 Dec: "from jobsinblr bring jobs that just apply on foundit directly";
 * the site's owner permits reading its API, 9 Dec). jobsinblr links each one to its Foundit page only, and most of those
 * go on to LinkedIn or the company (docs/foundit/TDD.md 2.5), so a listing here is stored only after Foundit's own job
 * details say Foundit takes the application itself (apply/sites/founditDirect.ts founditTakesApply). Pure: the walk and
 * that check are scripts/import-jobsinblr-foundit.ts's.
 */
import { asDate, plainText } from "../normalize";
import type { JobsinblrDetail } from "./jobsinblrNaukri";
import type { SiteListing } from "./siteListing";

export const FOUNDIT_JOB_ORIGIN = "https://www.foundit.in";

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const num = (value: unknown) => (value === null || value === undefined || value === "" ? null : Number.isFinite(Number(value)) ? Number(value) : null);

/** Foundit's job id at the end of its job page address ("…-bengaluru-bangalore-india-70206821"). */
export function founditJobId(link: string): string | null {
  try {
    const url = new URL(link);
    if (!/^(www\.)?foundit\.in$/i.test(url.hostname) || !url.pathname.startsWith("/job/")) return null;
    return url.pathname.match(/-(\d{6,12})\/?$/)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** The Foundit link of a jobsinblr record and its job id, or null. */
export function founditLinkOf(detail: JobsinblrDetail): { link: string; jobId: string } | null {
  const links = Array.isArray(detail.applyLinks) ? detail.applyLinks.flatMap((item) => (item && typeof item === "object" && typeof (item as { link?: unknown }).link === "string" ? [(item as { link: string }).link] : [])) : [];
  for (const link of links) {
    const jobId = founditJobId(link);
    if (jobId) return { link, jobId };
  }
  return null;
}

/** The smallest experience a record asks for, in years, or null. */
export function minYearsOf(detail: JobsinblrDetail) {
  return num(detail.minExperience);
}

/** The listing for one jobsinblr Foundit record, Foundit's own Apply (`applyKind` site); null when it is not storable. */
export function founditListingOf(id: string, detail: JobsinblrDetail): SiteListing | null {
  if (detail.softDeleted === true) return null;
  const title = text(detail.title);
  const postedAt = asDate(text(detail.metadataPostedAt));
  const found = founditLinkOf(detail);
  if (!title || !postedAt || !found) return null;
  const company = (detail.company && typeof detail.company === "object" ? detail.company : {}) as Record<string, unknown>;
  const name = text(company.name);
  if (!name) return null;
  const skills = Array.isArray(detail.skillLabels) ? detail.skillLabels.map(text).filter(Boolean) : [];
  const places = Array.isArray(detail.locations) ? (detail.locations as Array<Record<string, unknown>>) : [];
  const cities = [...new Set(places.map((place) => text(place.city)).filter(Boolean))];
  const offices = places.map((place) => [text(place.city), text(place.state), text(place.country) || "India"].filter(Boolean).join(", ")).filter(Boolean);
  const min = num(detail.minExperience);
  const max = num(detail.maxExperience);
  const years = min === null ? "" : max !== null && max > min ? `Foundit lists ${min}-${max} years of experience.` : `Foundit lists ${min} years of experience.`;
  const description = [plainText(text(detail.description)), skills.length > 0 ? `Key skills: ${skills.join(", ")}` : "", years].filter(Boolean).join("\n\n");
  const logo = /^https:\/\//i.test(text(company.logo)) ? text(company.logo) : null;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || `jib-${text(company.id)}`;
  return {
    externalId: found.jobId,
    title,
    location: cities.join(", ") || offices[0] || "India",
    description,
    applyUrl: `${FOUNDIT_JOB_ORIGIN}${new URL(found.link).pathname}`,
    postedAt,
    isRemote: text(detail.workMode) === "remote",
    offices,
    raw: {
      jobsinblrId: id,
      detailed: true,
      walkinJob: /\bwalk[\s-]?in\b/i.test(title) || null,
      experience: min !== null ? `${min}-${max ?? min} Yrs` : null,
      tagsAndSkills: skills.join(",") || null,
      via: "jobsinblr",
    },
    applyKind: "site",
    applyVia: null,
    company: { slug, name, logoUrl: logo },
  };
}
