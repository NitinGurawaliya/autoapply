import { z } from "zod";
import { asDate, plainText } from "../normalize";
import type { ApplyKind, SiteListing, SiteSearch } from "./siteListing";

/**
 * Naukri listings, as Naukri's own search and job pages fetched them in the user's signed-in window (Phase K,
 * docs/naukri/TDD.md 4.6). Pure: JSON in, FetchedJob out, no browser (the pages are read in modules/apply/sites/naukri.ts).
 * A listing Naukri does not apply to itself sends the user to the company's site: kept only when that site is a board we
 * have an adapter for (`applyVia`), never otherwise, so the feed never offers a job the agent cannot apply to.
 */

export const NAUKRI_ORIGIN = "https://www.naukri.com";

export type { ApplyKind } from "./siteListing";
/** A Naukri listing is a SiteListing; "site" is Naukri's own Apply. */
export type NaukriListing = SiteListing;

const placeholderSchema = z.object({ type: z.string(), label: z.string() });
const listingSchema = z.object({
  jobId: z.union([z.string(), z.number()]).transform(String),
  title: z.string(),
  companyName: z.string(),
  companyId: z.union([z.string(), z.number()]).nullish(),
  groupId: z.union([z.string(), z.number()]).nullish(),
  logoPath: z.string().nullish(),
  jdURL: z.string(),
  placeholders: z.array(placeholderSchema).default([]),
  tagsAndSkills: z.string().nullish(),
  jobDescription: z.string().nullish(),
  createdDate: z.union([z.number(), z.string()]),
  minimumExperience: z.union([z.string(), z.number()]).nullish(),
  maximumExperience: z.union([z.string(), z.number()]).nullish(),
  companyApplyJob: z.boolean().nullish(),
  applyRedirectUrl: z.string().nullish(),
  questionnaireIdPresent: z.boolean().nullish(),
  mode: z.string().nullish(),
  wfhType: z.union([z.string(), z.number()]).nullish(),
  consultant: z.boolean().nullish(),
  walkinJob: z.boolean().nullish(),
});
type Listing = z.infer<typeof listingSchema>;

const searchSchema = z.object({ noOfJobs: z.number().nullish(), jobDetails: z.array(z.unknown()).default([]) });

const detailSchema = z.object({
  jobDetails: z.object({
    jobId: z.union([z.string(), z.number()]).transform(String),
    description: z.string().nullish(),
    locations: z.array(z.object({ label: z.string() })).default([]),
    keySkills: z.object({ other: z.array(z.object({ label: z.string() })).default([]), preferred: z.array(z.object({ label: z.string() })).default([]) }).nullish(),
    wfhType: z.union([z.string(), z.number()]).nullish(),
    minimumExperience: z.union([z.string(), z.number()]).nullish(),
    maximumExperience: z.union([z.string(), z.number()]).nullish(),
    hideApplyButton: z.boolean().nullish(),
  }),
});

const placeholder = (listing: Listing, type: string) => listing.placeholders.find((item) => item.type === type)?.label.trim() ?? "";

// Worded "N-M years of experience" so tagging.ts requiredYears reads the lower bound, as it does on every board
// ("Experience: 1-3 years" was read as 3).
function years(min: unknown, max: unknown) {
  if (min === null || min === undefined || min === "") return "";
  const low = Number(min);
  const high = Number(max);
  if (!Number.isFinite(low)) return "";
  return Number.isFinite(high) && high > low ? `Naukri lists ${low}-${high} years of experience.` : `Naukri lists ${low} years of experience.`;
}

/** The text tagging, matching and the feed's `terms` read: description, then the skills and years Naukri lists apart. */
function describe(body: string, skills: string[], experience: string) {
  return [plainText(body), skills.length > 0 ? `Key skills: ${skills.join(", ")}` : "", experience].filter(Boolean).join("\n\n");
}

/**
 * How the listing is applied to. `boardOfHost` names the board whose form host a URL is on (boards.ts formHost), or
 * null; passed in so this file stays free of the board registry.
 */
export function applyKindOf(listing: { companyApplyJob?: boolean | null; applyRedirectUrl?: string | null }, boardOfHost: (host: string) => string | null): { kind: ApplyKind; via: string | null; url: string | null } {
  if (!listing.companyApplyJob) return { kind: "site", via: null, url: null };
  if (!listing.applyRedirectUrl) return { kind: "none", via: null, url: null };
  let url: URL;
  try {
    url = new URL(listing.applyRedirectUrl);
  } catch {
    return { kind: "none", via: null, url: null };
  }
  if (url.protocol !== "https:" || url.username || url.password) return { kind: "none", via: null, url: null };
  const board = boardOfHost(url.hostname.toLowerCase());
  return board ? { kind: "board", via: board, url: url.toString() } : { kind: "none", via: null, url: null };
}

function toListing(raw: unknown, boardOfHost: (host: string) => string | null): NaukriListing | null {
  const parsed = listingSchema.safeParse(raw);
  if (!parsed.success) return null;
  const listing = parsed.data;
  const postedAt = asDate(typeof listing.createdDate === "string" && /^\d+$/.test(listing.createdDate) ? Number(listing.createdDate) : listing.createdDate);
  if (!listing.title.trim() || !postedAt || !listing.jdURL.startsWith("/")) return null;
  const apply = applyKindOf(listing, boardOfHost);
  const skills = (listing.tagsAndSkills ?? "").split(",").map((skill) => skill.trim()).filter(Boolean);
  const slug = String(listing.groupId ?? listing.companyId ?? "").trim() || listing.companyName.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const logo = listing.logoPath && /^https:\/\//i.test(listing.logoPath) ? listing.logoPath : null;
  return {
    externalId: listing.jobId,
    title: listing.title.trim(),
    location: placeholder(listing, "location"),
    description: describe(listing.jobDescription ?? "", skills, years(listing.minimumExperience, listing.maximumExperience)),
    applyUrl: apply.kind === "board" && apply.url ? apply.url : `${NAUKRI_ORIGIN}${listing.jdURL}`,
    postedAt,
    isRemote: String(listing.wfhType ?? "") === "2" || /^remote\b/i.test(placeholder(listing, "location")),
    raw: {
      jobId: listing.jobId,
      jdURL: listing.jdURL,
      companyApplyJob: listing.companyApplyJob ?? null,
      applyRedirectUrl: listing.applyRedirectUrl ?? null,
      questionnaireIdPresent: listing.questionnaireIdPresent ?? null,
      mode: listing.mode ?? null,
      wfhType: listing.wfhType ?? null,
      consultant: listing.consultant ?? null,
      walkinJob: listing.walkinJob ?? null,
      experience: placeholder(listing, "experience") || null,
      salary: placeholder(listing, "salary") || null,
      tagsAndSkills: listing.tagsAndSkills ?? null,
    },
    applyKind: apply.kind,
    applyVia: apply.via,
    company: { slug, name: listing.companyName.trim(), logoUrl: logo },
  };
}

/** The listings of one search page; a malformed listing is skipped, never guessed. `total` is Naukri's own count. */
export function fromSearch(json: unknown, boardOfHost: (host: string) => string | null): { total: number | null; listings: NaukriListing[]; skipped: number } {
  const parsed = searchSchema.safeParse(json);
  if (!parsed.success) return { total: null, listings: [], skipped: 0 };
  const listings: NaukriListing[] = [];
  let skipped = 0;
  for (const raw of parsed.data.jobDetails) {
    const listing = toListing(raw, boardOfHost);
    if (listing) listings.push(listing);
    else skipped += 1;
  }
  return { total: parsed.data.noOfJobs ?? null, listings, skipped };
}

/** The listing with the full posting from the job page: whole description, every location, skills, work type. */
export function withDetail(listing: NaukriListing, json: unknown): NaukriListing {
  const parsed = detailSchema.safeParse(json);
  if (!parsed.success || parsed.data.jobDetails.jobId !== listing.externalId) return listing;
  const detail = parsed.data.jobDetails;
  const skills = [...(detail.keySkills?.preferred ?? []), ...(detail.keySkills?.other ?? [])].map((skill) => skill.label.trim()).filter(Boolean);
  const description = detail.description ? describe(detail.description, skills, years(detail.minimumExperience, detail.maximumExperience)) : listing.description;
  return {
    ...listing,
    description,
    offices: detail.locations.map((place) => place.label.trim()).filter(Boolean),
    isRemote: listing.isRemote || String(detail.wfhType ?? "") === "2",
    raw: { ...listing.raw, detailed: true, hideApplyButton: detail.hideApplyButton ?? null },
  };
}

// The phrase Naukri is searched with for each of our tracks (modules/jobs/functions.ts TRACKS).
export const TRACK_SEARCH: Record<string, string> = {
  ml_ai: "machine learning engineer",
  data_science: "data scientist",
  data_engineering: "data engineer",
  security: "security engineer",
  devops: "devops engineer",
  mobile: "mobile developer",
  frontend: "frontend developer",
  backend: "backend developer",
  fullstack: "full stack developer",
  qa: "qa engineer",
  embedded: "embedded engineer",
  solutions: "solutions engineer",
  eng_management: "engineering manager",
  software: "software engineer",
};

/**
 * Naukri's department (its `functionAreaIdGid` filter) a track's jobs sit in, read off Naukri's own filter on 8 Dec: 3
 * Data Science & Analytics, 5 Engineering - Software & QA, 8 IT & Information Security. A company bucket (K27) is cut by
 * it: the company's name alone lists every department's jobs, and a role phrase added to the name is matched loosely
 * ("deloitte java developer" listed Deloitte's tax jobs), while the name with the department and the years band listed
 * exactly its junior software openings.
 */
export const TRACK_DEPARTMENT: Record<string, number> = { ml_ai: 3, data_science: 3, data_engineering: 3, security: 8 };
export const SOFTWARE_DEPARTMENT = 5;
export function departmentOf(track: string): number {
  return TRACK_DEPARTMENT[track] ?? SOFTWARE_DEPARTMENT;
}

export type NaukriSearch = SiteSearch;

export const slugPart = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/**
 * Where every user's searches look besides their own city (owner, 23 Nov: a city-only search on the owner's account found
 * about five jobs a search): the big tech cities and remote. Naukri's own place slugs.
 */
export const EXTRA_LOCATIONS = ["bengaluru", "pune", "hyderabad", "remote"] as const;

/** A city's other spellings, as Naukri names its page ("bangalore" is "bengaluru"). */
const CITY_NAMES: Record<string, string> = { bangalore: "bengaluru", "bengaluru-bangalore": "bengaluru", gurgaon: "gurugram", bombay: "mumbai", "new-delhi": "delhi", calcutta: "kolkata", madras: "chennai" };

/**
 * The phrase Naukri is searched with for a stack the candidate shows (owner, 4 Dec: "bring the exact same jobs for the
 * skills the user has"): a field phrase ("full stack developer") brings every stack of the field, Java and .NET
 * included. `when`: alternatives, each a set of vocabulary skills (skills.ts) the candidate must all show. `tracks`:
 * the fields it serves; it is searched only for a user in one of them, and those fields' own phrase is then left out.
 * Naukri's own page names ("mern-stack-developer-jobs", "nodejs-developer-jobs").
 */
export const STACK_SEARCH: ReadonlyArray<{ phrase: string; when: readonly (readonly string[])[]; tracks: readonly string[] }> = [
  { phrase: "generative ai engineer", when: [["LLM"], ["Generative AI"], ["LangChain"], ["LangGraph"], ["RAG"], ["AI agents"], ["LlamaIndex"], ["OpenAI API"]], tracks: ["ml_ai"] },
  { phrase: "machine learning engineer", when: [["Machine learning"], ["Deep learning"], ["PyTorch"], ["TensorFlow"]], tracks: ["ml_ai"] },
  { phrase: "mern stack developer", when: [["React", "Node.js", "MongoDB"], ["React", "Node.js", "Express"]], tracks: ["fullstack"] },
  { phrase: "nextjs developer", when: [["Next.js"]], tracks: ["fullstack", "frontend"] },
  { phrase: "react developer", when: [["React"]], tracks: ["frontend"] },
  { phrase: "nodejs developer", when: [["Node.js"]], tracks: ["backend"] },
  { phrase: "python developer", when: [["Python", "FastAPI"], ["Python", "Django"], ["Python", "Flask"]], tracks: ["backend"] },
  { phrase: "java developer", when: [["Java", "Spring Boot"], ["Java", "Spring"], ["Java", "Hibernate"]], tracks: ["backend", "fullstack"] },
  { phrase: "dotnet developer", when: [[".NET"], ["ASP.NET"], ["C#"]], tracks: ["backend", "fullstack"] },
  { phrase: "angular developer", when: [["Angular"]], tracks: ["frontend"] },
  { phrase: "golang developer", when: [["Go"]], tracks: ["backend"] },
  { phrase: "php developer", when: [["PHP"], ["Laravel"]], tracks: ["backend", "fullstack"] },
  { phrase: "ruby on rails developer", when: [["Ruby on Rails"]], tracks: ["backend", "fullstack"] },
  { phrase: "react native developer", when: [["React Native"]], tracks: ["mobile"] },
  { phrase: "flutter developer", when: [["Flutter"]], tracks: ["mobile"] },
  { phrase: "android developer", when: [["Android"], ["Kotlin"], ["Jetpack Compose"]], tracks: ["mobile"] },
  { phrase: "ios developer", when: [["iOS"], ["Swift"], ["SwiftUI"]], tracks: ["mobile"] },
  { phrase: "data engineer", when: [["PySpark"], ["Apache Spark"], ["Databricks"], ["Airflow"], ["Snowflake"]], tracks: ["data_engineering"] },
  // Security (K27, 8 Dec): the field phrase alone missed most fresher openings. Naukri's last week at 1 year: security
  // engineer 94, penetration tester 50, cyber security analyst 16, soc analyst 15. The field's own phrase stays first.
  { phrase: "security engineer", when: [["OWASP"], ["Burp Suite"], ["Penetration testing"], ["SIEM"], ["Splunk"], ["Wireshark"]], tracks: ["security"] },
  { phrase: "penetration tester", when: [["Penetration testing"], ["Burp Suite"], ["OWASP"]], tracks: ["security"] },
  { phrase: "cyber security analyst", when: [["OWASP"], ["Wireshark"], ["SIEM"]], tracks: ["security"] },
  { phrase: "soc analyst", when: [["SIEM"], ["Splunk"], ["Wireshark"]], tracks: ["security"] },
];

/** At most this many stack phrases a user (the most prominent first): a budget for the field's other searches. */
const MAX_STACK_PHRASES = 6;

/**
 * The stack phrases for a candidate's skills, the most prominent first: ordered by where the earliest skill a phrase
 * needs appears in `skills` (skills.ts candidateShows: the resume's order, then the skills list). Only phrases for the
 * user's own tracks (any track when they have none). Also the tracks those phrases cover.
 */
export function stackPhrases(skills: readonly string[], tracks: readonly string[]): { phrases: string[]; covered: Set<string> } {
  const at = new Map(skills.map((skill, index) => [skill, index] as const));
  const found: Array<{ phrase: string; rank: number; tracks: readonly string[] }> = [];
  for (const search of STACK_SEARCH) {
    if (tracks.length > 0 && !search.tracks.some((track) => tracks.includes(track))) continue;
    const ranks = search.when.filter((set) => set.every((skill) => at.has(skill))).map((set) => Math.min(...set.map((skill) => at.get(skill)!)));
    if (ranks.length > 0) found.push({ phrase: search.phrase, rank: Math.min(...ranks), tracks: search.tracks });
  }
  const chosen = found.sort((a, b) => a.rank - b.rank).slice(0, MAX_STACK_PHRASES);
  return { phrases: chosen.map((item) => item.phrase), covered: new Set(chosen.flatMap((item) => item.tracks.filter((track) => tracks.includes(track)))) };
}

/**
 * The searches one run makes for a user, from what they already told us. With `skills` (the candidate's skills,
 * skills.ts candidateShows) that name a stack (owner, 4 Dec): their current title, then their stacks' phrases
 * (stackPhrases), then the phrase of each track no stack covers ("software engineer" only with no stack at all); each
 * phrase across India first (no place: one search covers every city), then in their city, then EXTRA_LOCATIONS.
 * Without: their tracks' phrases, then their current title; in their city, then EXTRA_LOCATIONS; field first, each
 * phrase in every place before the next phrase, so a small budget still covers the user's main field everywhere.
 * Their years either way. At most `limit`.
 */
export function planSearches(input: { tracks: string[]; currentTitle: string | null; city: string | null; yearsExperience: number | null; skills?: readonly string[] }, limit: number): NaukriSearch[] {
  const typed = input.city?.trim() ? input.city.trim() : null;
  // One city, one search (8 Dec: "Bangalore" and the shared "bengaluru" were read as two places, the same jobs twice).
  const city = typed ? (CITY_NAMES[slugPart(typed)] ?? typed) : null;
  const experience = input.yearsExperience != null && Number.isFinite(input.yearsExperience) ? Math.max(0, Math.round(input.yearsExperience)) : null;
  const places: string[] = [];
  for (const place of [city, ...EXTRA_LOCATIONS]) {
    if (place && !places.some((known) => slugPart(known) === slugPart(place))) places.push(place);
  }
  const title = input.currentTitle?.trim().toLowerCase().replace(/[^a-z0-9+#. ]+/g, " ").replace(/\s+/g, " ").trim();
  const stack = stackPhrases(input.skills ?? [], input.tracks);
  if (stack.phrases.length > 0) {
    const keywords: string[] = [];
    const add = (phrase: string | undefined) => {
      if (phrase && !keywords.some((known) => slugPart(known) === slugPart(phrase))) keywords.push(phrase);
    };
    if (title && title.length <= 60) add(title);
    stack.phrases.forEach(add);
    for (const track of input.tracks) if (track !== "software" && !stack.covered.has(track)) add(TRACK_SEARCH[track]);
    const searches = [null, ...places].flatMap((location) => keywords.map((keyword) => ({ keyword, location, experience })));
    return searches.slice(0, Math.max(0, limit));
  }
  const keywords: string[] = [];
  for (const track of input.tracks) {
    const phrase = TRACK_SEARCH[track];
    if (phrase && !keywords.includes(phrase)) keywords.push(phrase);
  }
  if (title && title.length <= 60 && !keywords.includes(title)) keywords.push(title);
  if (keywords.length === 0) keywords.push(TRACK_SEARCH.software);
  const searches = keywords.flatMap((keyword) => places.map((location) => ({ keyword, location, experience })));
  return searches.slice(0, Math.max(0, limit));
}

/**
 * Naukri's own search page for a search ("/backend-developer-jobs-in-bengaluru-2?experience=2&jobAge=7"), the page a
 * person would open; jobs posted in the last `jobAge` days. Page 1 has no number.
 */
export function searchUrl(search: NaukriSearch, page: number, jobAge = 7) {
  const path = `${slugPart(search.keyword)}-jobs${search.location ? `-in-${slugPart(search.location)}` : ""}${page > 1 ? `-${page}` : ""}`;
  const query = new URLSearchParams();
  if (search.experience != null) query.set("experience", String(search.experience));
  query.set("jobAge", String(jobAge));
  if (search.department != null) query.set("functionAreaIdGid", String(search.department));
  return `${NAUKRI_ORIGIN}/${path}?${query.toString()}`;
}
