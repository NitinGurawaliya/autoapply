// Job search (Phase Q, docs/search/TDD.md 4.3): its filters in the address and back. Pure, so the server page, the
// landing pages and the client controls build the same links. A filter left at its default stays out of the address.
import { isDepartment, type DepartmentId } from "@/lib/department";
import { isCityKey } from "@/modules/jobs/cities";

/** Experience bands, by the years a job asks at least (`Job.experienceMin`). */
export const EXP_BANDS = [
  { key: "0-1", label: "Fresher", min: 0, max: 1 },
  { key: "1-3", label: "1–3 yrs", min: 2, max: 3 },
  { key: "3-5", label: "3–5 yrs", min: 4, max: 5 },
  { key: "5-10", label: "5–10 yrs", min: 6, max: 9 },
  { key: "10+", label: "10+ yrs", min: 10, max: 99 },
] as const;
export type ExpBand = (typeof EXP_BANDS)[number]["key"];

/** Posted within this many days (0: any time). */
export const SEARCH_DAYS = [0, 1, 3, 7] as const;

export const SEARCH_PAGE_SIZE = 20;
/** Signed in, the last page a search pages to (TDD 4.6); signed out, page 1 only. */
export const SEARCH_MAX_PAGE = 50;
export const SEARCH_Q_MAX = 80;

export type SearchParams = {
  q: string;
  /** City keys (cities.ts), any of them. */
  cities: string[];
  exp: ExpBand | "";
  field: DepartmentId | "";
  /** An employer's slug (Employer.slug). */
  employer: string;
  days: number;
  /** Only jobs whose board states pay. */
  pay: boolean;
  /** Only jobs open to remote work. */
  remote: boolean;
  /** "best" orders by relevance when words are typed; without words the order is always newest. */
  sort: "best" | "new";
  page: number;
};

export const DEFAULT_SEARCH: SearchParams = { q: "", cities: [], exp: "", field: "", employer: "", days: 0, pay: false, remote: false, sort: "best", page: 1 };

type Query = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

/** Cleans a typed query: one line, single spaces, at most 80 characters. */
export const cleanQuery = (q: string) => q.replace(/\s+/g, " ").trim().slice(0, SEARCH_Q_MAX);

export function parseSearchParams(query: Query): SearchParams {
  const exp = one(query.exp);
  const field = one(query.field);
  const days = Number(one(query.days));
  const page = Math.floor(Number(one(query.page)));
  const cities = [...new Set(one(query.city).split(",").map((key) => key.trim().toLowerCase()).filter(isCityKey))].slice(0, 6);
  return {
    q: cleanQuery(one(query.q)),
    cities,
    exp: EXP_BANDS.some((band) => band.key === exp) ? (exp as ExpBand) : "",
    field: isDepartment(field) ? field : "",
    employer: /^[a-z0-9-]{2,60}$/.test(one(query.company)) ? one(query.company) : "",
    days: (SEARCH_DAYS as readonly number[]).includes(days) ? days : 0,
    pay: one(query.pay) === "1",
    remote: one(query.remote) === "1",
    sort: one(query.sort) === "new" ? "new" : "best",
    page: Number.isFinite(page) && page >= 1 ? Math.min(page, SEARCH_MAX_PAGE) : 1,
  };
}

/** The address of a search: `base` is /search, or a landing page whose own filters are left out of the query. */
export function searchHref(params: SearchParams, base = "/search", omit: Partial<Record<keyof SearchParams, true>> = {}): string {
  const out = new URLSearchParams();
  if (params.q && !omit.q) out.set("q", params.q);
  if (params.cities.length > 0 && !omit.cities) out.set("city", params.cities.join(","));
  if (params.exp && !omit.exp) out.set("exp", params.exp);
  if (params.field && !omit.field) out.set("field", params.field);
  if (params.employer && !omit.employer) out.set("company", params.employer);
  if (params.days) out.set("days", String(params.days));
  if (params.pay) out.set("pay", "1");
  if (params.remote) out.set("remote", "1");
  if (params.sort === "new") out.set("sort", "new");
  if (params.page > 1) out.set("page", String(params.page));
  const query = out.toString().replace(/%2C/g, ",");
  return query ? `${base}?${query}` : base;
}

/** The same search with one change, back on page 1 (every filter change starts over). */
export const withChange = (params: SearchParams, change: Partial<SearchParams>): SearchParams => ({ ...params, page: 1, ...change });

/** Picking a city keeps the others (any of them); picking it again drops it. */
export const toggleCity = (params: SearchParams, key: string): SearchParams =>
  withChange(params, { cities: params.cities.includes(key) ? params.cities.filter((city) => city !== key) : [...params.cities, key] });
