/**
 * Foundit's own job search (owner, 15 Dec: jobsinblr's Foundit jobs were 2 of 208 applicable, so the jobs come from
 * Foundit's search, read through the user's proxy and session as its search page reads it). Pure: a search row says
 * whether Foundit takes the apply itself; the job's details give the description stored. The read is
 * scripts/import-foundit-search.ts's (apply/sites/founditDirect.ts search, detail).
 */
import { plainText } from "../normalize";
import { FOUNDIT_JOB_ORIGIN } from "./jobsinblrFoundit";
import type { SiteListing } from "./siteListing";

export type FounditRow = Record<string, unknown>;

const text = (value: unknown) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
const years = (value: unknown) => {
  const raw = value && typeof value === "object" ? (value as { years?: unknown }).years : value;
  return raw === null || raw === undefined || raw === "" || !Number.isFinite(Number(raw)) ? null : Number(raw);
};

/** The rows of one search reply. */
export function founditRows(json: unknown): FounditRow[] {
  const top = (json && typeof json === "object" ? json : {}) as { jobSearchResponse?: { data?: unknown } };
  return Array.isArray(top.jobSearchResponse?.data) ? (top.jobSearchResponse.data as FounditRow[]).filter((row) => row && typeof row === "object" && row.jobId) : [];
}

/** When a row was posted, or null. */
export function postedOf(row: FounditRow): Date | null {
  const at = Number(row.createdAt);
  return Number.isFinite(at) && at > 0 ? new Date(at) : null;
}

/** Why a search row is not one Foundit applies to itself for this user (null: it is). */
export function rowRefusal(row: FounditRow): string | null {
  if (row.isTestJob === true) return "test_job";
  // closedAt is when the job expires (a future date on an open job), not a closing.
  const expires = Number(row.closedAt);
  if (row.activeJob === false || row.isJobActive === false || (Number.isFinite(expires) && expires > 0 && expires < Date.now())) return "closed";
  if (text(row.jobSource) && text(row.jobSource) !== "ORGANIC") return `source_${text(row.jobSource).toLowerCase()}`;
  if (text(row.redirectUrl)) return "company_site";
  if (!row.quickApplyJob) return "no_quick_apply";
  if (row.isApplied === true) return "already_applied";
  return null;
}

/** The smallest experience a row asks for, in years, or null. */
export function minYearsOfRow(row: FounditRow) {
  return years(row.minimumExperience);
}

/** The listing for one search row and its job details (Foundit's own Apply), or null when it is not storable. */
export function founditSearchListing(row: FounditRow, detailJson: unknown): SiteListing | null {
  const detail = ((detailJson && typeof detailJson === "object" ? (detailJson as { jobDetailResponse?: unknown }).jobDetailResponse : null) ?? {}) as Record<string, unknown>;
  const jobId = text(row.jobId);
  const title = text(row.title);
  const postedAt = postedOf(row);
  const name = row.hideCompanyName ? "" : text(row.companyName).replace(/^\*+$/, "");
  if (!/^\d{5,12}$/.test(jobId) || !title || !postedAt) return null;
  const path = text(row.seoJdUrl) || text(row.jdUrl);
  const applyUrl = path.startsWith("/job/") ? `${FOUNDIT_JOB_ORIGIN}${path}` : `${FOUNDIT_JOB_ORIGIN}/job/${jobId}`;
  const places = Array.isArray(detail.locations) ? (detail.locations as Array<Record<string, unknown>>) : [];
  const cities = [...new Set(places.map((place) => text(place.city)).filter(Boolean))];
  const location = cities.join(", ") || text(row.locations) || "India";
  const skills = Array.isArray(row.skills) ? (row.skills as unknown[]).map((skill) => (skill && typeof skill === "object" ? text((skill as { text?: unknown }).text) : text(skill))).filter(Boolean) : [];
  const min = years(row.minimumExperience);
  const max = years(row.maximumExperience);
  const span = min === null ? "" : max !== null && max > min ? `Foundit lists ${min}-${max} years of experience.` : `Foundit lists ${min} years of experience.`;
  const body = plainText(text(detail.description) || text(detail.jobDescription));
  if (!body) return null;
  const description = [body, skills.length > 0 ? `Key skills: ${skills.join(", ")}` : "", span].filter(Boolean).join("\n\n");
  const company = name || "Confidential company (Foundit)";
  const slug = company.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || `foundit-${text(row.companyId)}`;
  const logo = /^https:\/\//i.test(text(row.companyLogoUrl)) ? text(row.companyLogoUrl) : null;
  return {
    externalId: jobId,
    title,
    location,
    description,
    applyUrl,
    postedAt,
    isRemote: /\bremote\b/i.test(location),
    offices: places.map((place) => [text(place.city), text(place.state), text(place.country) || "India"].filter(Boolean).join(", ")).filter(Boolean),
    raw: {
      detailed: true,
      walkinJob: Boolean(row.walkInVenue) || /\bwalk[\s-]?in\b/i.test(title) || null,
      experience: min !== null ? `${min}-${max ?? min} Yrs` : null,
      tagsAndSkills: skills.join(",") || null,
      founditQuestionnaire: Boolean(row.questionnaire),
      via: "foundit_search",
    },
    applyKind: "site",
    applyVia: null,
    company: { slug, name: company, logoUrl: logo },
  };
}
