import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { DEPARTMENTS, type DepartmentId } from "@/lib/department";
import { EXP_BANDS, ROLES, SEARCH_MAX_PAGE, SEARCH_PAGE_SIZE, cleanQuery, type ExpBand, type SearchParams } from "@/lib/search-url";
import { CITIES, cityLabel, REMOTE } from "./cities";
import { APPLY_BOARDS } from "./pool";
import { PRIVATE_SOURCES, SIGNED_IN_LISTED } from "./private-sources";

/**
 * Job search over every open job we hold in India (Phase Q, docs/search/TDD.md 4.2-4.3). Postgres full-text search on
 * `Job.search` (migration job_search), the city keys and department columns, and counts beside every filter, each
 * leaving out its own filter so a chip says what picking it would give. Public columns only.
 *
 * Who sees what (owner, 11 Dec): the counts always cover every source, Naukri included (the database's size is the
 * point); the list leaves out private sources (PRIVATE_SOURCES: Naukri, Hirist) for a signed-out viewer and stops at
 * page 1. A signed-in viewer sees every listing and pages to SEARCH_MAX_PAGE.
 */

// Never searched: the mock board's test jobs, and Hirist, not live yet (owner, 7 Dec).
const HIDDEN_SOURCES = ["mock", "hirist"];
const PRIVATE_LISTING = PRIVATE_SOURCES.filter((source) => !HIDDEN_SOURCES.includes(source));

export type SearchViewer = { userId: string } | null;

export type SearchResult = {
  id: string;
  title: string;
  company: string;
  employerSlug: string | null;
  logoUrl: string | null;
  location: string;
  cities: string[];
  experienceMin: number | null;
  postedAt: Date;
  department: DepartmentId;
  skills: string[];
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  source: string;
  remoteType: string;
  /** The start of the posting as plain text, for two lines on a card. */
  snippet: string;
  /** On a board the agent applies on (APPLY_BOARDS): the card offers Apply. */
  applyable: boolean;
};

export type FacetOption = { key: string; label: string; count: number };

export type SearchFacets = {
  /** Jobs matching every filter, private sources included. */
  total: number;
  /** Of those, the ones a signed-out viewer may see listed. */
  listable: number;
  cities: FacetOption[];
  exp: FacetOption[];
  fields: FacetOption[];
  employers: FacetOption[];
  days: FacetOption[];
  pay: number;
  remote: number;
  /** The same search with one filter dropped: the "nearest wider search" when nothing matches. */
  wider: { cities: number; exp: number; field: number };
};

export type SearchPage = {
  params: SearchParams;
  results: SearchResult[];
  /** Null when the counts timed out: the results still show. */
  facets: SearchFacets | null;
  /** The employer the company filter names, for its chip. */
  employer: { slug: string; name: string } | null;
  /** Jobs this viewer may page through (signed out: the public ones on page 1). */
  listable: number | null;
  page: number;
  lastPage: number;
  ms: number;
};

const FACET_TIMEOUT_MS = 1500;
const CACHE_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; page: SearchPage }>();

// `companyIds`: the board accounts of the employer the company filter names (a job belongs to a Company row).
type Filters = { query: Prisma.Sql | null; companyIds: string[] | null; params: SearchParams };

/** The rows every search starts from: open, in India, a searched source, matching the typed words. */
function baseWhere({ query }: Filters): Prisma.Sql {
  return Prisma.sql`j."closedAt" IS NULL AND j.eligibility IN ('india', 'remote_india') AND j.source NOT IN (${Prisma.join(HIDDEN_SOURCES)})
    ${query ? Prisma.sql`AND j.search @@ ${query}` : Prisma.empty}`;
}

const band = (key: ExpBand) => EXP_BANDS.find((item) => item.key === key)!;

/** Each filter as a condition on the row (`j` columns); `null` when the filter is off. */
function conditions({ params, companyIds }: Filters): Record<"cities" | "exp" | "field" | "role" | "employer" | "days" | "pay" | "remote", Prisma.Sql | null> {
  const exp = params.exp ? band(params.exp) : null;
  return {
    cities: params.cities.length > 0 ? Prisma.sql`j.cities && ${params.cities}::text[]` : null,
    exp: exp ? Prisma.sql`j."experienceMin" BETWEEN ${exp.min} AND ${exp.max}` : null,
    field: params.field ? Prisma.sql`j.department = ${params.field}` : null,
    role: params.role ? Prisma.sql`j."roleFamily" = ${params.role}` : null,
    employer: params.employer ? Prisma.sql`j."companyId" = ANY(${companyIds ?? []}::text[])` : null,
    days: params.days ? Prisma.sql`j."postedAt" > now() - make_interval(days => ${params.days}::int)` : null,
    pay: params.pay ? Prisma.sql`j."salaryMin" IS NOT NULL` : null,
    remote: params.remote ? Prisma.sql`${REMOTE.key} = ANY(j.cities)` : null,
  };
}

type Name = keyof ReturnType<typeof conditions>;
const all = (conds: ReturnType<typeof conditions>, without?: Name) => {
  const parts = (Object.entries(conds) as Array<[Name, Prisma.Sql | null]>).filter(([name, sql]) => sql && name !== without).map(([, sql]) => sql!);
  return parts.length > 0 ? Prisma.join(parts, " AND ") : Prisma.sql`TRUE`;
};

/**
 * The counts, as four statements run side by side over the rows the words match: the plain counts, cities, experience
 * and field, companies. A facet counts the rows that pass every filter but its own. Each has a statement timeout; a
 * facet that runs out is left out, never the results.
 */
function facetSqls(filters: Filters): Record<"plain" | "cities" | "groups" | "employers", Prisma.Sql> {
  const c = conditions(filters);
  const flag = (name: Name) => c[name] ?? Prisma.sql`TRUE`;
  const but = (without?: Name) =>
    Prisma.join((Object.keys(c) as Name[]).filter((name) => name !== without).map((name) => Prisma.raw(`ok_${name}`)), " AND ");
  const bands = Prisma.join(EXP_BANDS.map((item) => Prisma.sql`WHEN j."experienceMin" BETWEEN ${item.min} AND ${item.max} THEN ${item.key}`), " ");
  // The matched rows with a flag per filter. Without words every column comes from Job_search_open_idx alone.
  const f = Prisma.sql`f AS (
      SELECT j.cities, j.department, j."postedAt", j."companyId", j.source, j."roleFamily",
        CASE ${bands} END AS band,
        ${flag("cities")} AS ok_cities, ${flag("exp")} AS ok_exp, ${flag("field")} AS ok_field, ${flag("role")} AS ok_role, ${flag("employer")} AS ok_employer,
        ${flag("days")} AS ok_days, ${flag("pay")} AS ok_pay, ${flag("remote")} AS ok_remote,
        (j."salaryMin" IS NOT NULL) AS paid
      FROM "Job" j
      WHERE ${baseWhere(filters)})`;
  return {
    plain: Prisma.sql`WITH ${f}
      SELECT
        count(*) FILTER (WHERE ${but()})::int AS total,
        count(*) FILTER (WHERE ${but()} AND source <> ALL(${PRIVATE_LISTING}::text[]))::int AS listable,
        count(*) FILTER (WHERE ${but("days")} AND "postedAt" > now() - interval '1 day')::int AS days1,
        count(*) FILTER (WHERE ${but("days")} AND "postedAt" > now() - interval '3 days')::int AS days3,
        count(*) FILTER (WHERE ${but("days")} AND "postedAt" > now() - interval '7 days')::int AS days7,
        count(*) FILTER (WHERE ${but("pay")} AND paid)::int AS pay,
        count(*) FILTER (WHERE ${but("remote")} AND ${REMOTE.key} = ANY(cities))::int AS remote,
        count(*) FILTER (WHERE ${but("cities")})::int AS wider_cities,
        count(*) FILTER (WHERE ${but("exp")})::int AS wider_exp,
        count(*) FILTER (WHERE ${but("field")})::int AS wider_field
      FROM f`,
    cities: Prisma.sql`WITH ${f}
      SELECT k, count(*)::int AS n FROM f, unnest(f.cities) AS k WHERE ${but("cities")} GROUP BY k`,
    groups: Prisma.sql`WITH ${f}
      SELECT 'exp' AS facet, band AS k, count(*)::int AS n FROM f WHERE ${but("exp")} AND band IS NOT NULL GROUP BY band
      UNION ALL
      SELECT 'field', department, count(*)::int FROM f WHERE ${but("field")} AND department IS NOT NULL GROUP BY department`,
    // Grouped by board account first, the employer joined after: no join over every matched row.
    employers: Prisma.sql`WITH ${f}
      SELECT e.slug AS k, e.name AS l, sum(x.n)::int AS n
      FROM (SELECT "companyId", count(*) AS n FROM f WHERE ${but("employer")} GROUP BY "companyId") x
      JOIN "Company" c ON c.id = x."companyId" JOIN "Employer" e ON e.id = c."employerId"
      GROUP BY e.id ORDER BY n DESC LIMIT 10`,
  };
}

/** One statement under a timeout; null when it fails or runs out (logged, without the words searched). */
async function bounded<T>(name: string, sql: Prisma.Sql): Promise<T[] | null> {
  try {
    const [, rows] = await db.$transaction([db.$executeRaw`SELECT set_config('statement_timeout', ${String(FACET_TIMEOUT_MS)}, true)`, db.$queryRaw<T[]>(sql)]);
    return rows;
  } catch (error) {
    console.warn(`search ${name} counts failed: ${error instanceof Error ? error.message.split("\n").slice(-1)[0] : String(error)}`);
    return null;
  }
}

async function facetCounts(filters: Filters): Promise<SearchFacets | null> {
  type Plain = { total: number; listable: number; days1: number; days3: number; days7: number; pay: number; remote: number; wider_cities: number; wider_exp: number; wider_field: number };
  const sql = facetSqls(filters);
  const [plain, cities, groups, employers] = await Promise.all([
    bounded<Plain>("plain", sql.plain),
    bounded<{ k: string; n: number }>("city", sql.cities),
    bounded<{ facet: string; k: string; n: number }>("group", sql.groups),
    bounded<{ k: string; l: string; n: number }>("company", sql.employers),
  ]);
  const row = plain?.[0];
  if (!row) return null;
  const cityOrder = new Map([...CITIES, REMOTE].map((city, i) => [city.key, i]));
  const group = (facet: string, key: string) => groups?.find((x) => x.facet === facet && x.k === key)?.n ?? 0;
  return {
    total: row.total,
    listable: row.listable,
    cities: (cities ?? [])
      .map(({ k, n }) => ({ key: k, label: cityLabel(k) ?? k, count: n }))
      .sort((a, b) => b.count - a.count || (cityOrder.get(a.key) ?? 99) - (cityOrder.get(b.key) ?? 99)),
    exp: groups ? EXP_BANDS.map((item) => ({ key: item.key, label: item.label, count: group("exp", item.key) })) : [],
    fields: groups ? DEPARTMENTS.map((item) => ({ key: item.id as string, label: item.label as string, count: group("field", item.id) })).sort((a, b) => b.count - a.count) : [],
    employers: (employers ?? []).map(({ k, l, n }) => ({ key: k, label: l, count: n })),
    days: [
      { key: "1", label: "Last 24 hours", count: row.days1 },
      { key: "3", label: "Last 3 days", count: row.days3 },
      { key: "7", label: "Last week", count: row.days7 },
    ],
    pay: row.pay,
    remote: row.remote,
    wider: { cities: row.wider_cities, exp: row.wider_exp, field: row.wider_field },
  };
}

function resultSql(filters: Filters, viewer: SearchViewer, page: number): Prisma.Sql {
  const { params, query } = filters;
  const c = conditions(filters);
  const visible = viewer ? Prisma.empty : Prisma.sql`AND j.source NOT IN (${Prisma.join(PRIVATE_LISTING)})`;
  // Relevance, with a small lift for recent postings; newest when asked or when nothing is typed.
  const order =
    query && params.sort === "best"
      ? Prisma.sql`ts_rank_cd(j.search, ${query}) * (1 + 0.5 / (1 + extract(epoch FROM now() - j."postedAt") / 604800.0)) DESC, j."postedAt" DESC, j.id`
      : Prisma.sql`j."postedAt" DESC, j.id`;
  return Prisma.sql`
    SELECT j.id, j.title, coalesce(e.name, c.name) AS company, e.slug AS "employerSlug", coalesce(e."logoUrl", c."logoUrl") AS "logoUrl",
      j.location, j.cities, j."experienceMin", j."postedAt", coalesce(j.department, 'other') AS department, j.skills[1:6] AS skills,
      j."salaryMin", j."salaryMax", j."salaryCurrency", j."salaryPeriod", j.source, j."remoteType", left(j.description, 1200) AS snippet
    FROM "Job" j JOIN "Company" c ON c.id = j."companyId" LEFT JOIN "Employer" e ON e.id = c."employerId"
    WHERE ${baseWhere(filters)} AND ${all(c)} ${visible}
    ORDER BY ${order}
    LIMIT ${SEARCH_PAGE_SIZE} OFFSET ${(page - 1) * SEARCH_PAGE_SIZE}`;
}

const codePoint = (value: number) => (value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : " ");

/** Plain text from the start of a posting (boards send HTML or markdown): tags, entities and markup out, one line. */
export function plainSnippet(text: string, max = 240): string {
  const plain = text
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, hex: string) => codePoint(parseInt(hex, 16)))
    .replace(/&#(\d{1,7});/g, (_, dec: string) => codePoint(Number(dec)))
    .replace(/&[a-z]+;/gi, " ")
    .replace(/[*_#>`]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > max ? `${plain.slice(0, max).replace(/\s+\S*$/, "")}…` : plain;
}

async function resultRows(filters: Filters, viewer: SearchViewer, page: number): Promise<SearchResult[]> {
  const rows = await db.$queryRaw<SearchResult[]>(resultSql(filters, viewer, page));
  return rows.map((row) => ({ ...row, snippet: plainSnippet(row.snippet ?? ""), applyable: APPLY_BOARDS.includes(row.source) }));
}

/** The employer a company filter names, by its slug or an old slug (EmployerAlias), with its board accounts. */
async function employerBySlug(slug: string): Promise<{ slug: string; name: string; companyIds: string[] } | null> {
  if (!slug) return null;
  const select = { id: true, slug: true, name: true, companies: { select: { id: true } } } as const;
  const employer =
    (await db.employer.findUnique({ where: { slug }, select })) ??
    (await db.employerAlias.findUnique({ where: { slug }, select: { employer: { select } } }))?.employer ??
    null;
  return employer ? { slug: employer.slug, name: employer.name, companyIds: employer.companies.map((company) => company.id) } : null;
}

const filtersOf = (params: SearchParams, companyIds: string[] | null): Filters => ({
  query: params.q ? Prisma.sql`websearch_to_tsquery('simple', ${params.q})` : null,
  companyIds,
  params,
});

/**
 * One search: a page of results and the counts. `viewer` null is signed out: page 1 only and no private listing.
 * The first page of a search with no words is cached for 5 minutes (landing pages and the empty search).
 */
export async function searchJobs(input: SearchParams, viewer: SearchViewer): Promise<SearchPage> {
  const started = Date.now();
  const params: SearchParams = { ...input, q: cleanQuery(input.q), page: viewer ? Math.min(Math.max(1, input.page), SEARCH_MAX_PAGE) : 1 };
  const key = params.q || params.page > 1 ? null : JSON.stringify({ ...params, viewer: viewer ? "in" : "out" });
  const hit = key ? cache.get(key) : null;
  if (hit && Date.now() - hit.at < CACHE_MS) return { ...hit.page, ms: Date.now() - started };

  const employer = await employerBySlug(params.employer);
  const filters = filtersOf(params, employer?.companyIds ?? null);
  const [facets, rows] = await Promise.all([facetCounts(filters), resultRows(filters, viewer, params.page)]);
  const reachable = facets ? (viewer ? facets.total : facets.listable) : null;
  const lastPage = viewer ? Math.max(1, Math.min(SEARCH_MAX_PAGE, Math.ceil((reachable ?? rows.length) / SEARCH_PAGE_SIZE))) : 1;
  const page: SearchPage = {
    params,
    results: rows,
    facets,
    employer: employer ? { slug: employer.slug, name: employer.name } : null,
    listable: reachable,
    page: params.page,
    lastPage,
    ms: Date.now() - started,
  };
  // Time and size only; the words of a signed-in person's search stay out of the log (TDD 4.7).
  console.info(`search ${page.ms} ms, ${facets?.total ?? "?"} jobs${viewer ? "" : `, q="${params.q}"`}`);
  if (key) {
    if (cache.size > 500) cache.clear();
    cache.set(key, { at: Date.now(), page });
  }
  return page;
}

export type SearchOverview = {
  total: number;
  companies: number;
  newIn3Days: number;
  fresher: number;
  remote: number;
  fields: FacetOption[];
  cities: FacetOption[];
  employers: FacetOption[];
  roles: FacetOption[];
};

const OVERVIEW_MS = 60 * 60 * 1000;
let overview: { at: number; value: Promise<SearchOverview> } | null = null;

async function readOverview(): Promise<SearchOverview> {
  const where = baseWhere({ query: null, companyIds: null, params: { q: "" } as SearchParams });
  const [plain, fields, cities, employers, roles] = await Promise.all([
    db.$queryRaw<Array<{ total: number; companies: number; fresh: number; fresher: number; remote: number }>>`
      SELECT count(*)::int AS total, count(DISTINCT j."companyId")::int AS companies,
        count(*) FILTER (WHERE j."postedAt" > now() - interval '3 days')::int AS fresh,
        count(*) FILTER (WHERE j."experienceMin" <= 1)::int AS fresher,
        count(*) FILTER (WHERE ${REMOTE.key} = ANY(j.cities))::int AS remote
      FROM "Job" j WHERE ${where}`,
    db.$queryRaw<Array<{ k: string; n: number }>>`SELECT j.department AS k, count(*)::int AS n FROM "Job" j WHERE ${where} AND j.department IS NOT NULL GROUP BY 1`,
    db.$queryRaw<Array<{ k: string; n: number }>>`SELECT k, count(*)::int AS n FROM "Job" j, unnest(j.cities) AS k WHERE ${where} GROUP BY k ORDER BY n DESC LIMIT 12`,
    db.$queryRaw<Array<{ k: string; l: string; n: number }>>`
      SELECT e.slug AS k, e.name AS l, sum(x.n)::int AS n
      FROM (SELECT j."companyId", count(*) AS n FROM "Job" j WHERE ${where} GROUP BY 1) x
      JOIN "Company" c ON c.id = x."companyId" JOIN "Employer" e ON e.id = c."employerId"
      GROUP BY e.id ORDER BY n DESC LIMIT 8`,
    db.$queryRaw<Array<{ k: string; n: number }>>`SELECT j."roleFamily" AS k, count(*)::int AS n FROM "Job" j WHERE ${where} AND j."roleFamily" = ANY(${ROLES.map((role) => role.key)}::text[]) GROUP BY 1`,
  ]);
  const row = plain[0];
  const count = (rows: Array<{ k: string; n: number }>, key: string) => rows.find((x) => x.k === key)?.n ?? 0;
  return {
    total: row.total,
    companies: row.companies,
    newIn3Days: row.fresh,
    fresher: row.fresher,
    remote: row.remote,
    fields: DEPARTMENTS.filter((item) => item.id !== "other").map((item) => ({ key: item.id as string, label: item.label as string, count: count(fields, item.id) })),
    cities: cities.filter(({ k }) => k !== REMOTE.key).map(({ k, n }) => ({ key: k, label: cityLabel(k) ?? k, count: n })),
    employers: employers.map(({ k, l, n }) => ({ key: k, label: l, count: n })),
    roles: ROLES.map((role) => ({ key: role.key as string, label: role.label as string, count: count(roles, role.key) })).filter((role) => role.count > 0).sort((a, b) => b.count - a.count),
  };
}

/**
 * The front page's numbers (design/search.html 1): open jobs, companies, new ones, and counts by field, city, employer
 * and role. Every source counts, Naukri included (TDD 4.2). Read at most once an hour per instance; a stale copy is
 * served while the next one is read.
 */
export async function searchOverview(): Promise<SearchOverview> {
  const now = Date.now();
  if (!overview || now - overview.at > OVERVIEW_MS) {
    const previous = overview;
    const value = readOverview();
    overview = { at: now, value };
    value.catch(() => {
      if (overview?.value === value) overview = previous;
    });
    if (previous) return previous.value.catch(() => value);
  }
  return overview.value;
}

const hubCache: { at: number; value: Promise<Map<string, number>> } = { at: 0, value: Promise.resolve(new Map()) };

/** The key of a landing page's count: its role or field (or neither), and its one city (or none). */
export const hubCountKey = (params: Pick<SearchParams, "role" | "field" | "cities">) =>
  `${params.role ? `role:${params.role}` : params.field ? `field:${params.field}` : ""}|${params.cities[0] ?? ""}`;

async function readHubCounts(): Promise<Map<string, number>> {
  const where = baseWhere({ query: null, companyIds: null, params: { q: "" } as SearchParams });
  // One pass over the open jobs, a city row each: by role and city, field and city, role, field, city. GROUPING tells
  // which set a row belongs to (a bit set = that column summed over).
  const rows = await db.$queryRaw<Array<{ r: string | null; d: string | null; c: string | null; g: number; n: number }>>`
    SELECT j."roleFamily" AS r, j.department AS d, c, GROUPING(j."roleFamily", j.department, c)::int AS g, count(DISTINCT j.id)::int AS n
    FROM "Job" j LEFT JOIN LATERAL unnest(j.cities) AS c ON TRUE
    WHERE ${where}
    GROUP BY GROUPING SETS ((j."roleFamily", c), (j.department, c), (j."roleFamily"), (j.department), (c))`;
  const out = new Map<string, number>();
  for (const row of rows) {
    const role = row.g === 2 || row.g === 3 ? row.r : null;
    const field = row.g === 4 || row.g === 5 ? row.d : null;
    const city = row.g === 2 || row.g === 4 || row.g === 6 ? row.c : "";
    if (city === null || (row.g !== 6 && !role && !field)) continue;
    out.set(`${role ? `role:${role}` : field ? `field:${field}` : ""}|${city}`, row.n);
  }
  return out;
}

/**
 * Jobs per landing page (Q6, TDD 4.5), every source counted as on the page: for the sitemap and a page's noindex.
 * Read at most once an hour per instance, like the front page's numbers.
 */
export async function hubCounts(): Promise<Map<string, number>> {
  if (Date.now() - hubCache.at > OVERVIEW_MS) {
    const previous = hubCache.value;
    hubCache.at = Date.now();
    hubCache.value = readHubCounts().catch(() => previous);
  }
  return hubCache.value;
}

/**
 * Signed in: the signed-in sites (Naukri) this person has connected, as the feed counts them (connected, needs sign-in
 * again, limited). A Naukri job applies through the person's own account, so without one its card says to connect.
 */
export async function connectedSites(userId: string): Promise<Set<string>> {
  const rows = await db.siteConnection.findMany({ where: { userId, site: { in: [...SIGNED_IN_LISTED] }, status: { in: ["connected", "needs_signin", "limited"] } }, select: { site: true } });
  return new Set(rows.map((row) => row.site));
}

/** Signed in (Q5): the person's latest application to each of these jobs, for the card's status. */
export async function myApplicationsFor(userId: string, jobIds: string[]): Promise<Map<string, { applicationId: string; status: string }>> {
  if (jobIds.length === 0) return new Map();
  const rows = await db.$queryRaw<Array<{ jobId: string; id: string; status: string }>>`
    SELECT DISTINCT ON (a."jobId") a."jobId", a.id, a.status FROM "Application" a
    WHERE a."userId" = ${userId} AND a."jobId" = ANY(${jobIds}::text[]) ORDER BY a."jobId", a."createdAt" DESC`;
  return new Map(rows.map((row) => [row.jobId, { applicationId: row.id, status: row.status }]));
}

/** Companies for the company box: a typed name, misspelt or not ("infosis" finds Infosys), by trigram. */
export async function suggestEmployers(term: string): Promise<Array<{ slug: string; name: string }>> {
  const typed = term.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 60);
  if (typed.length < 2) return [];
  return db.$queryRaw<Array<{ slug: string; name: string }>>`
    SELECT slug, name FROM "Employer"
    WHERE lower(name) % ${typed} OR lower(name) LIKE ${`${typed.replace(/[%_\\]/g, "")}%`}
    ORDER BY (lower(name) LIKE ${`${typed.replace(/[%_\\]/g, "")}%`}) DESC, similarity(lower(name), ${typed}) DESC, "openIndia" DESC, name
    LIMIT 8`;
}

/**
 * For scripts/search-test.ts: the database's own time for one search's statements (EXPLAIN ANALYZE), which run in
 * parallel, so the search costs the slowest of them plus planning. Network time is the caller's to add.
 */
export async function explainSearch(input: SearchParams, viewer: SearchViewer): Promise<{ facetsMs: number; resultsMs: number }> {
  const params: SearchParams = { ...input, q: cleanQuery(input.q) };
  const employer = await employerBySlug(params.employer);
  const filters = filtersOf(params, employer?.companyIds ?? null);
  const time = async (sql: Prisma.Sql) => {
    const rows = await db.$queryRaw<Array<{ "QUERY PLAN": Array<{ "Planning Time": number; "Execution Time": number }> }>>(Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`);
    const plan = rows[0]["QUERY PLAN"][0];
    return plan["Planning Time"] + plan["Execution Time"];
  };
  // One after another here, so they do not slow each other; in a search they run side by side.
  const facets: number[] = [];
  for (const sql of Object.values(facetSqls(filters))) facets.push(await time(sql));
  const resultsMs = await time(resultSql(filters, viewer, params.page));
  return { facetsMs: Math.max(...facets), resultsMs };
}
