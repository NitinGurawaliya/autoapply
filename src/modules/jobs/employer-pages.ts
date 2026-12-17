import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { DEPARTMENTS, departmentOf, isDepartment, type DepartmentId } from "@/lib/department";
import { cityLabel } from "./cities";
import { APPLY_BOARDS } from "./pool";
import type { ProfileFit } from "./profile-fit";
import { PRIVATE_SOURCES, SIGNED_IN_LISTED } from "./private-sources";
import { formatSalary } from "./salary";

// What the public company pages read (Phase W, docs/employers/TDD.md 4.9): named columns only, never `raw`,
// `questions`, an embedding or anything about a user; signed-in sources (Naukri) and the mock board never appear, and a
// job counts only while its company was read in the last 3 days (the same rule as Employer.openJobs).

export const LETTERS = "abcdefghijklmnopqrstuvwxyz".split("");
export const EMPLOYERS_PER_PAGE = 200;
export const JOBS_PER_PAGE = 50;
/** How long a signed-out company page's data and a company address's route are kept per instance (C2). */
const PAGE_TTL_MS = 10 * 60 * 1000;

export type EmployerRow = { slug: string; name: string; logoUrl: string | null; openJobs: number; openIndia: number; places: string };
/**
 * `openJobs` and `openIndia` count every listed source, Naukri included (Q7, docs/search/TDD.md 4.2); `publicJobs` is the
 * public boards' part (the stored Employer.openJobs), the part a signed-out visitor sees listed.
 */
export type EmployerHead = Omit<EmployerRow, "places"> & { id: string; domain: string | null; boards: string[]; publicJobs: number };
export type EmployerJobRow = {
  id: string;
  title: string;
  location: string;
  remoteType: string;
  postedAt: Date;
  source: string;
  companyName: string;
  department: DepartmentId;
  /** Posted in the last 3 days. */
  isNew: boolean;
  /** "5+ yrs" or "Fresher"; null when the posting does not say. */
  experience: string | null;
  /** The board's own pay field, formatted; null when it gives none. */
  salary: string | null;
  /** The agent applies on this job's board. */
  applyable: boolean;
  /** Signed in with a profile (X4): whether the job matches it and why not; null signed out. */
  fit: ProfileFit | null;
};
export type EmployerFilters = { q: string; department: DepartmentId | null };
export type EmployerPage =
  | {
      kind: "page";
      employer: EmployerHead;
      /** Signed in (X4): the jobs matching the person's profile, best first, whatever the page; empty signed out. */
      matched: EmployerJobRow[];
      india: EmployerJobRow[];
      abroad: EmployerJobRow[];
      page: number;
      pages: number;
      /** Jobs matching the search and the department, and how many of them are open to India. */
      total: number;
      indiaTotal: number;
      /** Jobs matching the search, in any department. */
      all: number;
      /** Open jobs (any search or department) posted in the last 7 days. */
      newThisWeek: number;
      /** Each department that has a job matching the search, biggest first. */
      departments: Array<{ id: DepartmentId; label: string; count: number }>;
      filters: EmployerFilters;
      /** Signed out: the employer's open Naukri jobs, counted above and not listed (Q7). 0 signed in. */
      hidden: number;
    }
  | { kind: "redirect"; slug: string };

/** The search text and department of a company page's address: trimmed, at most 80 characters; an unknown department is none. */
export function parseEmployerFilters(query: { q?: string | string[]; f?: string | string[] }): EmployerFilters {
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";
  const f = one(query.f);
  return { q: one(query.q).replace(/\s+/g, " ").trim().slice(0, 80), department: isDepartment(f) ? f : null };
}

const PRIVATE = [...PRIVATE_SOURCES];
const LISTED = [...SIGNED_IN_LISTED];
const BOARDS: string[] = [...APPLY_BOARDS];

// One city under its common name: the boards write Bangalore and Bengaluru, Gurgaon and Gurugram for one place.
const CITY_NAMES: Record<string, string> = { bangalore: "Bengaluru", bengaluru: "Bengaluru", bombay: "Mumbai", madras: "Chennai", calcutta: "Kolkata", gurgaon: "Gurugram", "new delhi": "Delhi", poona: "Pune" };

/** A listing's first place as a city name: no "India - " in front, one spelling per city, capitals if it came in lower case. */
function cityOf(location: string): string | null {
  const first = location.split(/[,;|/]/)[0]?.replace(/^\s*(india|ind|in)\s*[-:]\s*/i, "").trim() ?? "";
  // "US - California - Remote": a place in another country, listed on a job that is also open in India.
  if (first.length < 2 || /\d/.test(first) || /^[a-z]{2,3}\s+-\s/i.test(first)) return null;
  const known = CITY_NAMES[first.toLowerCase()];
  if (known) return known;
  return first === first.toLowerCase() ? first.replace(/\b[a-z]/g, (letter) => letter.toUpperCase()) : first;
}

/** "Bengaluru", "Bengaluru and Pune", "Bengaluru, Pune and 40 more": the cities of an employer's open India jobs. */
export function placesLine(locations: Array<{ location: string; n: number }>): string {
  const cities = new Map<string, number>();
  for (const row of locations) {
    const city = cityOf(row.location);
    if (city) cities.set(city, (cities.get(city) ?? 0) + row.n);
  }
  const ranked = [...cities].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([city]) => city);
  if (ranked.length === 0) return "";
  if (ranked.length === 1) return ranked[0]!;
  if (ranked.length === 2) return `${ranked[0]} and ${ranked[1]}`;
  return `${ranked[0]}, ${ranked[1]} and ${ranked.length - 2} more`;
}

type EmployerBase = { id: string; slug: string; name: string; logoUrl: string | null; openJobs: number; openIndia: number };

/** The cities of each employer's open India jobs, one read for a whole list. */
async function withPlaces(rows: EmployerBase[]): Promise<EmployerRow[]> {
  if (rows.length === 0) return [];
  const locations = await db.$queryRaw<Array<{ employerId: string; location: string; n: number }>>`
    SELECT c."employerId", j.location, count(*)::int AS n
    FROM "Company" c JOIN "Job" j ON j."companyId" = c.id
    WHERE c."employerId" = ANY(${rows.map((row) => row.id)}::text[]) AND j."closedAt" IS NULL
      AND j.eligibility IN ('india', 'remote_india') AND j.source <> ALL(${PRIVATE}::text[])
      AND c."lastFetchedAt" > now() - interval '3 days'
    GROUP BY 1, 2`;
  const by = new Map<string, Array<{ location: string; n: number }>>();
  for (const row of locations) by.set(row.employerId, [...(by.get(row.employerId) ?? []), { location: row.location, n: row.n }]);
  return rows.map(({ id, ...row }) => ({ ...row, places: placesLine(by.get(id) ?? []) }));
}

/** How many listed employers start with each letter ("0" for a digit or anything else). */
export async function letterCounts(): Promise<Array<{ letter: string; count: number }>> {
  return db.$queryRaw<Array<{ letter: string; count: number }>>`
    SELECT CASE WHEN left("nameKey", 1) ~ '[a-z]' THEN left("nameKey", 1) ELSE '0' END AS letter, count(*)::int AS count
    FROM "Employer" WHERE "openJobs" > 0 GROUP BY 1 ORDER BY 1`;
}

/** The employers with the most open India jobs. */
export async function topEmployers(n = 30): Promise<EmployerRow[]> {
  const rows = await db.$queryRaw<EmployerBase[]>`
    SELECT id, slug, name, "logoUrl", "openJobs", "openIndia" FROM "Employer"
    WHERE "openIndia" > 0 ORDER BY "openIndia" DESC, "openJobs" DESC, "nameKey" ASC LIMIT ${n}`;
  return withPlaces(rows);
}

/** Listed employers whose name starts with `letter` ("a"-"z", or "0" for the rest), alphabetical, 200 a page. */
export async function employersByLetter(letter: string, page: number): Promise<{ rows: EmployerRow[]; total: number; pages: number }> {
  if (letter !== "0" && !LETTERS.includes(letter)) return { rows: [], total: 0, pages: 0 };
  const like = letter === "0" ? null : `${letter}%`;
  const [counted] = await db.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM "Employer" WHERE "openJobs" > 0 AND (${like}::text IS NULL AND left("nameKey", 1) !~ '[a-z]' OR "nameKey" LIKE ${like})`;
  const total = counted?.n ?? 0;
  const pages = Math.max(1, Math.ceil(total / EMPLOYERS_PER_PAGE));
  const at = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const rows = await db.$queryRaw<EmployerBase[]>`
    SELECT id, slug, name, "logoUrl", "openJobs", "openIndia" FROM "Employer"
    WHERE "openJobs" > 0 AND (${like}::text IS NULL AND left("nameKey", 1) !~ '[a-z]' OR "nameKey" LIKE ${like})
    ORDER BY "nameKey" ASC, slug ASC LIMIT ${EMPLOYERS_PER_PAGE} OFFSET ${(at - 1) * EMPLOYERS_PER_PAGE}`;
  return { rows: await withPlaces(rows), total, pages };
}

// The A-Z directory (Phase C, C4, docs/companies/TDD.md 4.4): every company hiring now, Naukri-only ones included
// (counted, Q7), by open jobs on every listed source: openJobs (public boards) + privateJobs (Naukri). Names, logos and
// counts only, so a letter page of 300 stays light. Read at most once an hour per instance; the counts move hourly.

export const DIRECTORY_PER_PAGE = 300;
export type DirectoryRow = { slug: string; name: string; logoUrl: string | null; jobs: number };
export type HiringRow = DirectoryRow & { week: number };

const DIRECTORY_TTL_MS = 60 * 60 * 1000;
const directoryCache = new Map<string, { at: number; value: Promise<unknown> }>();
function hourly<T>(key: string, read: () => Promise<T>): Promise<T> {
  const hit = directoryCache.get(key);
  if (hit && Date.now() - hit.at < DIRECTORY_TTL_MS) return hit.value as Promise<T>;
  const value = read();
  directoryCache.set(key, { at: Date.now(), value });
  value.catch(() => directoryCache.delete(key));
  return value;
}

/** How many hiring companies start with each letter ("0" for the rest). */
export function directoryLetters(): Promise<Array<{ letter: string; count: number }>> {
  return hourly("letters", () =>
    db.$queryRaw<Array<{ letter: string; count: number }>>`
      SELECT CASE WHEN left("nameKey", 1) ~ '[a-z]' THEN left("nameKey", 1) ELSE '0' END AS letter, count(*)::int AS count
      FROM "Employer" WHERE "openJobs" + "privateJobs" > 0 GROUP BY 1 ORDER BY 1`,
  );
}

/** The companies with the most open jobs in India (Naukri's are India's), with how many were posted this week. */
export function hiringMost(n = 18): Promise<HiringRow[]> {
  return hourly(`top:${n}`, async () => {
    const rows = await db.$queryRaw<Array<DirectoryRow & { id: string }>>`
      SELECT id, slug, name, "logoUrl", ("openIndia" + "privateJobs")::int AS jobs FROM "Employer"
      WHERE "openIndia" + "privateJobs" > 0 ORDER BY "openIndia" + "privateJobs" DESC, "nameKey" ASC LIMIT ${n}`;
    const weeks = await db.$queryRaw<Array<{ id: string; week: number }>>`
      SELECT c."employerId" AS id, count(*)::int AS week FROM "Company" c JOIN "Job" j ON j."companyId" = c.id
      WHERE c."employerId" = ANY(${rows.map((row) => row.id)}::text[]) AND j."closedAt" IS NULL
        AND j."postedAt" > now() - interval '7 days' AND j.eligibility IN ('india', 'remote_india')
        AND (j.source = ANY(${LISTED}::text[]) OR (j.source <> ALL(${PRIVATE}::text[]) AND c."lastFetchedAt" > now() - interval '3 days'))
      GROUP BY 1`;
    const week = new Map(weeks.map((row) => [row.id, row.week]));
    return rows.map(({ id, ...row }) => ({ ...row, week: week.get(id) ?? 0 }));
  });
}

/** Hiring companies whose name starts with `letter` ("a"-"z", or "0" for the rest), alphabetical, 300 a page. */
export function directoryLetter(letter: string, page: number): Promise<{ rows: DirectoryRow[]; total: number; pages: number; page: number }> {
  if (letter !== "0" && !LETTERS.includes(letter)) return Promise.resolve({ rows: [], total: 0, pages: 0, page: 1 });
  const like = letter === "0" ? null : `${letter}%`;
  return hourly(`letter:${letter}:${Math.max(1, Math.floor(page) || 1)}`, async () => {
    const [counted] = await db.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM "Employer"
      WHERE "openJobs" + "privateJobs" > 0 AND (${like}::text IS NULL AND left("nameKey", 1) !~ '[a-z]' OR "nameKey" LIKE ${like})`;
    const total = counted?.n ?? 0;
    const pages = Math.max(1, Math.ceil(total / DIRECTORY_PER_PAGE));
    const at = Math.min(Math.max(1, Math.floor(page) || 1), pages);
    const rows = await db.$queryRaw<DirectoryRow[]>`
      SELECT slug, name, "logoUrl", ("openJobs" + "privateJobs")::int AS jobs FROM "Employer"
      WHERE "openJobs" + "privateJobs" > 0 AND (${like}::text IS NULL AND left("nameKey", 1) !~ '[a-z]' OR "nameKey" LIKE ${like})
      ORDER BY "nameKey" ASC, slug ASC LIMIT ${DIRECTORY_PER_PAGE} OFFSET ${(at - 1) * DIRECTORY_PER_PAGE}`;
    return { rows, total, pages, page: at };
  });
}

/** The company box (C4): hiring companies for a typed name, misspelt or not, with their logo and open jobs. */
export async function suggestCompanies(term: string): Promise<DirectoryRow[]> {
  const typed = term.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 60);
  if (typed.length < 2) return [];
  const prefix = `${typed.replace(/[%_\\]/g, "")}%`;
  return db.$queryRaw<DirectoryRow[]>`
    SELECT slug, name, "logoUrl", ("openJobs" + "privateJobs")::int AS jobs FROM "Employer"
    WHERE "openJobs" + "privateJobs" > 0 AND (lower(name) % ${typed} OR lower(name) LIKE ${prefix})
    ORDER BY (lower(name) LIKE ${prefix}) DESC, similarity(lower(name), ${typed}) DESC, "openJobs" + "privateJobs" DESC, name
    LIMIT 6`;
}

/** How a company hires (C5, docs/companies/TDD.md 4.3): counts over its open jobs on every listed source, never text. */
export type CompanyStats = {
  /** Roles posted in the last 7 days (the last of `pace`). */
  week: number;
  /** The middle half of the years the open jobs ask for, or null when too few say. */
  years: { low: number; high: number } | null;
  /** Roles posted in each 7 days back from now, oldest first, as far back as every one of its sources was read; at most 8. */
  pace: Array<{ week: string; n: number }>;
  cities: Array<{ key: string; label: string; n: number }>;
  cityCount: number;
  skills: Array<{ name: string; n: number }>;
};

const statsCache = new Map<string, { at: number; value: Promise<CompanyStats> }>();

export function companyStats(employerId: string): Promise<CompanyStats> {
  // Kept an hour per instance: these move by the day. A bounded map, oldest dropped first.
  const hit = statsCache.get(employerId);
  if (hit && Date.now() - hit.at < DIRECTORY_TTL_MS) return hit.value;
  const value = readStats(employerId);
  statsCache.delete(employerId);
  statsCache.set(employerId, { at: Date.now(), value });
  if (statsCache.size > 2000) statsCache.delete(statsCache.keys().next().value!);
  value.catch(() => statsCache.delete(employerId));
  return value;
}

async function readStats(employerId: string): Promise<CompanyStats> {
  const listed = Prisma.sql`((j.source <> ALL(${PRIVATE}::text[]) AND c."lastFetchedAt" > now() - interval '3 days') OR j.source = ANY(${LISTED}::text[]))`;
  const open = Prisma.sql`c."employerId" = ${employerId} AND j."closedAt" IS NULL AND ${listed}`;
  const [[head], pace, cities, skills] = await Promise.all([
    db.$queryRaw<Array<{ low: number | null; high: number | null; asked: number; cities: number }>>`
      SELECT percentile_disc(0.25) WITHIN GROUP (ORDER BY j."experienceMin") AS low,
             percentile_disc(0.75) WITHIN GROUP (ORDER BY j."experienceMin") AS high,
             count(j."experienceMin")::int AS asked,
             (SELECT count(DISTINCT k)::int FROM "Company" c JOIN "Job" j ON j."companyId" = c.id, unnest(j.cities) k WHERE ${open} AND k <> 'remote') AS cities
      FROM "Company" c JOIN "Job" j ON j."companyId" = c.id WHERE ${open}`,
    // Postings in each 7 days back from now, open or closed since, as far back as every one of its sources was being
    // read: before a source's first week its closed postings were never seen, so those weeks would look quieter than
    // they were. The last 7 days always count; they are the header's "this week".
    db.$queryRaw<Array<{ week: string; n: number }>>`
      WITH mine AS (
        SELECT j.source, j."postedAt", j."firstSeenAt" FROM "Company" c JOIN "Job" j ON j."companyId" = c.id
        WHERE c."employerId" = ${employerId} AND (j.source <> ALL(${PRIVATE}::text[]) OR j.source = ANY(${LISTED}::text[]))
          AND j."firstSeenAt" > now() - interval '400 days'
      ), since AS (
        SELECT max(first) AS at FROM (SELECT min("firstSeenAt") + interval '7 days' AS first FROM mine GROUP BY source) s
      )
      SELECT to_char(now() - (i + 1) * interval '7 days', 'YYYY-MM-DD') AS week,
             (SELECT count(*)::int FROM mine WHERE "postedAt" > now() - (i + 1) * interval '7 days' AND "postedAt" <= now() - i * interval '7 days') AS n
      FROM since, generate_series(0, 7) i
      WHERE i = 0 OR now() - (i + 1) * interval '7 days' >= coalesce(since.at, now())
      ORDER BY i DESC`,
    db.$queryRaw<Array<{ key: string; n: number }>>`
      SELECT k AS key, count(*)::int AS n FROM "Company" c JOIN "Job" j ON j."companyId" = c.id, unnest(j.cities) k
      WHERE ${open} AND k <> 'remote' GROUP BY k ORDER BY n DESC, k LIMIT 4`,
    db.$queryRaw<Array<{ name: string; n: number }>>`
      SELECT s AS name, count(*)::int AS n FROM "Company" c JOIN "Job" j ON j."companyId" = c.id, unnest(j.skills) s
      WHERE ${open} GROUP BY s ORDER BY n DESC, s LIMIT 8`,
  ]);
  const enough = head && head.asked >= 5 && head.low != null && head.high != null;
  return {
    week: pace[pace.length - 1]?.n ?? 0,
    years: enough ? { low: Math.round(head.low!), high: Math.round(head.high!) } : null,
    pace,
    cities: cities.map((row) => ({ key: row.key, label: cityLabel(row.key) ?? row.key, n: row.n })),
    cityCount: head?.cities ?? 0,
    skills,
  };
}

/**
 * Whether a company address leads anywhere, before the page streams (a layout asks, so a missing company is a real 404
 * and an old slug a real 308: a status cannot change once a loading screen has started the response). Two small reads.
 */
type Route = { kind: "ok" } | { kind: "redirect"; slug: string } | null;
const routeCache = new Map<string, { at: number; value: Promise<Route> }>();

export function employerRoute(slug: string): Promise<Route> {
  // Kept 10 minutes per instance, like the signed-out page (C2): the answer changes only when a company's jobs do.
  const hit = routeCache.get(slug);
  if (hit && Date.now() - hit.at < PAGE_TTL_MS) return hit.value;
  const value = readRoute(slug);
  routeCache.set(slug, { at: Date.now(), value });
  value.catch(() => routeCache.delete(slug));
  if (routeCache.size > 2000) routeCache.delete(routeCache.keys().next().value!);
  return value;
}

async function readRoute(slug: string): Promise<Route> {
  if (!/^[a-z0-9-]{2,60}$/.test(slug)) return null;
  const employer = await db.employer.findUnique({ where: { slug }, select: { id: true, openJobs: true } });
  if (employer) return employer.openJobs > 0 || (await signedInCounts(employer.id)).open > 0 ? { kind: "ok" } : null;
  const alias = await db.employerAlias.findUnique({ where: { slug }, select: { employer: { select: { id: true, slug: true, openJobs: true } } } });
  if (!alias) return null;
  return alias.employer.openJobs > 0 || (await signedInCounts(alias.employer.id)).open > 0 ? { kind: "redirect", slug: alias.employer.slug } : null;
}

/**
 * An employer's open jobs on the signed-in sources (Naukri), read live (Q7): counted on its page for everyone, listed
 * only signed in. Live, not stored with Employer.openJobs, so the count needs no worker of a newer version. Open is
 * open: Naukri's companies are not read one by one, so the 3-day rule of the public boards does not apply (as in search).
 */
async function signedInCounts(employerId: string): Promise<{ open: number; india: number }> {
  const [row] = await db.$queryRaw<Array<{ open: number; india: number }>>`
    SELECT count(*)::int AS open, count(*) FILTER (WHERE j.eligibility IN ('india', 'remote_india'))::int AS india
    FROM "Company" c JOIN "Job" j ON j."companyId" = c.id
    WHERE c."employerId" = ${employerId} AND j."closedAt" IS NULL AND j.source = ANY(${LISTED}::text[])`;
  return row ?? { open: 0, india: 0 };
}

/**
 * One employer's page: the employer and its open public jobs, India and remote India first, then the rest, newest
 * first, 50 to a page. `filters` narrows them by a search of the title and place and by department; the department
 * counts follow the search. An old slug (a merged employer's) gives a redirect; an unknown slug, or an employer with no
 * open public job, gives null (a 404). One read of the employer's jobs (a few thousand rows at most), filtered here.
 */
export async function employerPage(
  slug: string,
  page: number,
  filters: EmployerFilters = { q: "", department: null },
  /**
   * Signed in (X4, browse.ts employerFits): each job's fit to the person's profile; matching jobs leave the pages. A
   * function is called with the employer's id and read alongside the jobs (C2: one pass, no second read of the page).
   */
  fitsOf: Map<string, ProfileFit> | null | ((employerId: string) => Promise<Map<string, ProfileFit> | null>) = null,
  /** Signed in, Naukri's jobs are listed too (Q7); signed out they are only counted. */
  signedIn = false,
): Promise<EmployerPage | null> {
  if (!/^[a-z0-9-]{2,60}$/.test(slug)) return null;
  const employer = await db.employer.findUnique({ where: { slug }, select: { id: true, slug: true, name: true, logoUrl: true, domain: true, openJobs: true, openIndia: true } });
  if (!employer) {
    const alias = await db.employerAlias.findUnique({ where: { slug }, select: { employer: { select: { id: true, slug: true, openJobs: true } } } });
    if (!alias) return null;
    return alias.employer.openJobs > 0 || (await signedInCounts(alias.employer.id)).open > 0 ? { kind: "redirect", slug: alias.employer.slug } : null;
  }
  // The jobs this viewer is listed: the public boards read in the last 3 days, and signed in Naukri's open ones.
  const listedHere = signedIn
    ? Prisma.sql`((j.source <> ALL(${PRIVATE}::text[]) AND c."lastFetchedAt" > now() - interval '3 days') OR j.source = ANY(${LISTED}::text[]))`
    : Prisma.sql`(j.source <> ALL(${PRIVATE}::text[]) AND c."lastFetchedAt" > now() - interval '3 days')`;
  const extraRead = signedInCounts(employer.id);
  const fitsRead = typeof fitsOf === "function" ? fitsOf(employer.id).catch(() => null) : Promise.resolve(fitsOf);
  const rowsRead = db.$queryRaw<
    Array<{ id: string; title: string; location: string; remoteType: string; postedAt: Date; source: string; companyName: string; function: string | null; experienceMin: number | null; salaryMin: number | null; salaryMax: number | null; salaryCurrency: string | null; salaryPeriod: string | null; india: boolean }>
  >`
    SELECT j.id, j.title, j.location, j."remoteType", j."postedAt", j.source, c.name AS "companyName", j.function, j."experienceMin",
           j."salaryMin", j."salaryMax", j."salaryCurrency", j."salaryPeriod", (j.eligibility IN ('india', 'remote_india')) AS india
    FROM "Company" c JOIN "Job" j ON j."companyId" = c.id
    WHERE c."employerId" = ${employer.id} AND j."closedAt" IS NULL AND ${listedHere}
    ORDER BY (j.eligibility IN ('india', 'remote_india')) DESC, j."postedAt" DESC, j.id ASC
    LIMIT 5000`;
  const [extra, rows] = await Promise.all([extraRead, rowsRead]);
  if (employer.openJobs <= 0 && extra.open <= 0) return null;
  const fits = await fitsRead;
  const fresh = Date.now() - 3 * 24 * 60 * 60 * 1000;
  const needle = filters.q.toLowerCase();
  const matching = rows
    .filter((row) => !needle || row.title.toLowerCase().includes(needle) || row.location.toLowerCase().includes(needle))
    .map((row) => ({ ...row, department: departmentOf(row) }));
  const counts = new Map<DepartmentId, number>();
  for (const row of matching) counts.set(row.department, (counts.get(row.department) ?? 0) + 1);
  const departments = DEPARTMENTS.filter((department) => counts.has(department.id))
    .map((department) => ({ id: department.id, label: department.label, count: counts.get(department.id) ?? 0 }))
    .sort((a, b) => b.count - a.count || DEPARTMENTS.findIndex((d) => d.id === a.id) - DEPARTMENTS.findIndex((d) => d.id === b.id));
  const inDepartment = filters.department ? matching.filter((row) => row.department === filters.department) : matching;
  // Signed in: a job without a fit was left out of the person's judgement, for the reason given here.
  const fitOf = (row: (typeof matching)[number]): ProfileFit | null => {
    if (!fits) return null;
    const found = fits.get(row.id);
    if (found) return found;
    // A Naukri job outside the person's judgement: their Naukri account isn't connected (the feed reads only connected sites).
    const reason = LISTED.includes(row.source) ? "Connect your Naukri account to apply" : !BOARDS.includes(row.source) ? "Your agent can't apply on this board yet" : !row.india ? "Outside India" : "Posted over 60 days ago";
    return { matches: false, hard: true, score: null, reasons: [reason] };
  };
  const matched = inDepartment
    .filter((row) => fits?.get(row.id)?.matches)
    .sort((a, b) => (fits?.get(b.id)?.score ?? 0) - (fits?.get(a.id)?.score ?? 0));
  const matchedIds = new Set(matched.map((row) => row.id));
  const shown = matchedIds.size > 0 ? inDepartment.filter((row) => !matchedIds.has(row.id)) : inDepartment;
  const pages = Math.max(1, Math.ceil(shown.length / JOBS_PER_PAGE));
  const at = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const slice = shown.slice((at - 1) * JOBS_PER_PAGE, at * JOBS_PER_PAGE);
  const card = (row: (typeof slice)[number]): EmployerJobRow => ({
    id: row.id,
    title: row.title,
    location: row.location,
    remoteType: row.remoteType,
    postedAt: row.postedAt,
    source: row.source,
    companyName: row.companyName,
    department: row.department,
    isNew: row.postedAt.getTime() >= fresh,
    experience: row.experienceMin == null ? null : row.experienceMin <= 0 ? "Fresher" : `${row.experienceMin}+ yrs`,
    salary: formatSalary({ min: row.salaryMin, max: row.salaryMax, currency: row.salaryCurrency, period: row.salaryPeriod }),
    applyable: BOARDS.includes(row.source),
    fit: fitOf(row),
  });
  // The boards its jobs are on, the most used first, from the rows just read.
  const perBoard = new Map<string, number>();
  for (const row of rows) perBoard.set(row.source, (perBoard.get(row.source) ?? 0) + 1);
  const boards = [...perBoard].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([source]) => source);
  return {
    kind: "page",
    employer: {
      ...employer,
      openJobs: employer.openJobs + extra.open,
      openIndia: employer.openIndia + extra.india,
      publicJobs: employer.openJobs,
      boards,
    },
    matched: matched.map(card),
    india: slice.filter((row) => row.india).map(card),
    abroad: slice.filter((row) => !row.india).map(card),
    page: at,
    pages,
    total: shown.length,
    indiaTotal: shown.filter((row) => row.india).length,
    all: matching.length,
    newThisWeek: rows.filter((row) => row.postedAt.getTime() >= Date.now() - 7 * 24 * 60 * 60 * 1000).length,
    departments,
    filters,
    hidden: signedIn ? 0 : extra.open,
  };
}

// Signed out, a company page is the same for everyone: its data is kept 10 minutes per instance (C2,
// docs/companies/TDD.md 3.3), at most 500 pages, the oldest dropped first. A failed read is not kept.
const pageCache = new Map<string, { at: number; value: Promise<EmployerPage | null> }>();

/** employerPage for a signed-out visitor, from the 10-minute cache. */
export function publicEmployerPage(slug: string, page: number, filters: EmployerFilters = { q: "", department: null }): Promise<EmployerPage | null> {
  const key = `${slug}|${page}|${filters.q}|${filters.department ?? ""}`;
  const hit = pageCache.get(key);
  if (hit && Date.now() - hit.at < PAGE_TTL_MS) return hit.value;
  const value = employerPage(slug, page, filters, null, false);
  pageCache.set(key, { at: Date.now(), value });
  value.catch(() => pageCache.delete(key));
  if (pageCache.size > 500) pageCache.delete(pageCache.keys().next().value!);
  return value;
}

export type MyApplication = { applicationId: string; status: string };

/**
 * What a signed-in person has already done at this employer: their latest application to each of these jobs, and how
 * many jobs here they have applied to (those still counting: not failed, blocked or cancelled) and how many were sent.
 */
export async function myApplicationsAt(userId: string, employerId: string, jobIds: string[]): Promise<{ byJob: Map<string, MyApplication>; applied: number; sent: number }> {
  const [latest, [totals]] = await Promise.all([
    jobIds.length === 0
      ? Promise.resolve([] as Array<{ jobId: string; id: string; status: string }>)
      : db.$queryRaw<Array<{ jobId: string; id: string; status: string }>>`
          SELECT DISTINCT ON (a."jobId") a."jobId", a.id, a.status FROM "Application" a
          WHERE a."userId" = ${userId} AND a."jobId" = ANY(${jobIds}::text[]) ORDER BY a."jobId", a."createdAt" DESC`,
    db.$queryRaw<Array<{ applied: number; sent: number }>>`
      SELECT count(DISTINCT a."jobId") FILTER (WHERE a.status NOT IN ('failed', 'blocked', 'cancelled'))::int AS applied,
             count(DISTINCT a."jobId") FILTER (WHERE a.status = 'submitted')::int AS sent
      FROM "Application" a JOIN "Job" j ON j.id = a."jobId" JOIN "Company" c ON c.id = j."companyId"
      WHERE a."userId" = ${userId} AND c."employerId" = ${employerId}`,
  ]);
  return { byJob: new Map(latest.map((row) => [row.jobId, { applicationId: row.id, status: row.status }])), applied: totals?.applied ?? 0, sent: totals?.sent ?? 0 };
}

// The sitemaps (W7): the listed employers, and the open jobs whose page carries JobPosting data (an open job of a public
// source on a board the agent applies on, its company read in the last 3 days: lib/job-posting.ts postingIndexable).
export const SITEMAP_JOBS_PER_FILE = 45_000;

/** How many open jobs have an indexable page. */
export async function indexableJobCount(): Promise<number> {
  const [row] = await db.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM "Job" j JOIN "Company" c ON c.id = j."companyId"
    WHERE j."closedAt" IS NULL AND j.source = ANY(${BOARDS}::text[]) AND j.source <> ALL(${PRIVATE}::text[])
      AND c."lastFetchedAt" > now() - interval '3 days'`;
  return row?.n ?? 0;
}

/** Every listed employer's slug and when its jobs were last read. */
export async function sitemapEmployers(): Promise<Array<{ slug: string; updatedAt: Date }>> {
  return db.$queryRaw<Array<{ slug: string; updatedAt: Date }>>`SELECT slug, "updatedAt" FROM "Employer" WHERE "openJobs" > 0 ORDER BY slug`;
}

/** One file's worth of indexable open jobs, in a stable order. */
export async function sitemapJobs(file: number): Promise<Array<{ id: string; title: string; companyName: string; fetchedAt: Date }>> {
  return db.$queryRaw<Array<{ id: string; title: string; companyName: string; fetchedAt: Date }>>`
    SELECT j.id, j.title, c.name AS "companyName", j."fetchedAt"
    FROM "Job" j JOIN "Company" c ON c.id = j."companyId"
    WHERE j."closedAt" IS NULL AND j.source = ANY(${BOARDS}::text[]) AND j.source <> ALL(${PRIVATE}::text[])
      AND c."lastFetchedAt" > now() - interval '3 days'
    ORDER BY j.id LIMIT ${SITEMAP_JOBS_PER_FILE} OFFSET ${file * SITEMAP_JOBS_PER_FILE}`;
}
