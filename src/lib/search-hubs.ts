// Landing pages for search (Phase Q6, docs/search/TDD.md 4.5): a role or a field, a city, or both, at an address of its
// own (/search/backend-developer-jobs-in-bengaluru). Pure, so the page, the links and the sitemap build the same ones.
import type { DepartmentId } from "@/lib/department";
import { DEFAULT_SEARCH, ROLES, searchHref, type RoleKey, type SearchParams } from "@/lib/search-url";

/** Roles (by the reading's role family) and fields (departments), each with its address word. */
const ROLE_SLUGS: Record<RoleKey, string> = {
  software: "software-engineer",
  devops: "devops",
  data_engineering: "data-engineer",
  ml_ai: "ai-ml",
  backend: "backend-developer",
  fullstack: "full-stack-developer",
  qa: "software-testing",
  embedded: "embedded-engineer",
  security: "cyber-security",
  data_science: "data-scientist",
  frontend: "frontend-developer",
  mobile: "mobile-app-developer",
  solutions: "solutions-engineer",
  eng_management: "engineering-manager",
};
const FIELD_SLUGS: Partial<Record<DepartmentId, string>> = {
  engineering: "engineering",
  data: "data-and-ai",
  product: "product",
  design: "design",
  sales: "sales-and-business",
  marketing: "marketing",
  finance: "finance",
  people: "hr",
  operations: "operations",
};
/** The cities with landing pages: the twelve with the most jobs. Remote has its own page, "remote-jobs". */
export const HUB_CITIES = ["bengaluru", "mumbai", "delhi-ncr", "hyderabad", "pune", "chennai", "kolkata", "ahmedabad", "kochi", "coimbatore", "jaipur", "chandigarh"] as const;
const REMOTE_HUB = "remote-jobs";
/** A landing page with fewer jobs than this is not indexed, nor in the sitemap (TDD 4.5). */
export const HUB_MIN_JOBS = 5;

const bySlug = new Map<string, Pick<SearchParams, "role" | "field">>([
  ...Object.entries(ROLE_SLUGS).map(([role, slug]) => [slug, { role: role as RoleKey, field: "" as const }] as const),
  ...Object.entries(FIELD_SLUGS).map(([field, slug]) => [slug, { role: "" as const, field: field as DepartmentId }] as const),
]);

/** The filters a landing page stands for, or null for an address that is not one. */
export function hubParams(hub: string): SearchParams | null {
  if (hub === REMOTE_HUB) return { ...DEFAULT_SEARCH, cities: ["remote"] };
  const match = /^(?:([a-z-]+?)-)?jobs(?:-in-([a-z-]+))?$/.exec(hub);
  if (!match) return null;
  const [, subject, city] = match;
  if (!subject && !city) return null;
  const what = subject ? bySlug.get(subject) : { role: "" as const, field: "" as const };
  if (!what) return null;
  if (city && !(HUB_CITIES as readonly string[]).includes(city)) return null;
  return { ...DEFAULT_SEARCH, ...what, cities: city ? [city] : [] };
}

/** The landing page for these filters' role or field and city, or null when they are not one (words, a company, more cities). */
export function hubOf(params: SearchParams): string | null {
  if (params.q || params.employer || params.cities.length > 1 || (params.role && params.field)) return null;
  const city = params.cities[0] ?? "";
  if (city === "remote") return params.role || params.field ? null : REMOTE_HUB;
  if (city && !(HUB_CITIES as readonly string[]).includes(city)) return null;
  const subject = params.role ? ROLE_SLUGS[params.role] : params.field ? FIELD_SLUGS[params.field] : "";
  if (params.field && !subject) return null;
  if (!subject && !city) return null;
  return `${subject ? `${subject}-` : ""}jobs${city ? `-in-${city}` : ""}`;
}

/**
 * The address of a search: its landing page when it has one, the rest (experience, a page, the order) in the query;
 * else /search with everything in the query.
 */
export function searchPath(params: SearchParams): string {
  const hub = hubOf(params);
  return hub ? searchHref(params, `/search/${hub}`, { role: true, field: true, cities: true }) : searchHref(params);
}

/** Every landing page, for the sitemap (which keeps the ones with enough jobs). */
export function allHubs(): Array<{ hub: string; params: SearchParams }> {
  const subjects: Array<Pick<SearchParams, "role" | "field">> = [
    ...ROLES.map((role) => ({ role: role.key, field: "" as const })),
    ...(Object.keys(FIELD_SLUGS) as DepartmentId[]).map((field) => ({ role: "" as const, field })),
  ];
  const out: SearchParams[] = [{ ...DEFAULT_SEARCH, cities: ["remote"] }];
  for (const city of HUB_CITIES) out.push({ ...DEFAULT_SEARCH, cities: [city] });
  for (const subject of subjects) {
    out.push({ ...DEFAULT_SEARCH, ...subject });
    for (const city of HUB_CITIES) out.push({ ...DEFAULT_SEARCH, ...subject, cities: [city] });
  }
  return out.map((params) => ({ hub: hubOf(params)!, params }));
}
