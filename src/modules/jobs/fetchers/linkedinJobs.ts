/**
 * LinkedIn's Easy Apply jobs (L3, docs/linkedin/TDD.md 4.4): from the user's own Easy Apply searches, read through the
 * user's proxy and session as LinkedIn's search page reads them (apply/sites/linkedinDirect.ts search, job). Pure: a
 * job's own record (`jobPostings/<id>`) becomes the listing stored. The read is scripts/import-linkedin-search.ts's.
 */
import { plainText } from "../normalize";
import type { SiteListing } from "./siteListing";

export const LINKEDIN_JOB_ORIGIN = "https://www.linkedin.com";

const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** The listing a LinkedIn Easy Apply job's own record makes; null for one that is not an open Easy Apply job. */
export function linkedinListing(jobId: string, json: unknown): SiteListing | null {
  const job = record(json);
  if (!job || !/^\d{6,14}$/.test(jobId)) return null;
  const method = record(job.applyMethod);
  if (!/OnsiteApply$/.test(Object.keys(method ?? {})[0] ?? "")) return null;
  if (text(job.jobState) !== "LISTED" || record(job.applyingInfo)?.closed === true) return null;
  const title = text(job.title);
  const listedAt = typeof job.listedAt === "number" ? new Date(job.listedAt) : null;
  const body = plainText(text(record(job.description)?.text));
  if (!title || !listedAt || !body) return null;
  const details = record(job.companyDetails);
  const company = details ? record(details[Object.keys(details)[0] ?? ""]) : null;
  const name = text(record(company?.companyResolutionResult)?.name) || text(company?.companyName) || "Confidential company (LinkedIn)";
  const companyUrl = text(record(company?.companyResolutionResult)?.url);
  const handle = companyUrl.match(/\/company\/([^/?#]+)/)?.[1] ?? "";
  const slug = (handle || name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || `linkedin-${jobId}`;
  const location = text(job.formattedLocation) || "India";
  const level = text(job.formattedExperienceLevel);
  const remote = job.workRemoteAllowed === true;
  const description = [body, level ? `LinkedIn lists this as ${level}.` : ""].filter(Boolean).join("\n\n");
  return {
    externalId: jobId,
    title,
    location: remote && !/\bremote\b/i.test(location) ? `${location} (Remote)` : location,
    description,
    applyUrl: `${LINKEDIN_JOB_ORIGIN}/jobs/view/${jobId}/`,
    postedAt: listedAt,
    isRemote: remote,
    offices: [location],
    raw: { detailed: true, experience: level || null, employment: text(job.formattedEmploymentStatus) || null, via: "linkedin_search" },
    applyKind: "site",
    applyVia: null,
    company: { slug, name, logoUrl: null },
  };
}
