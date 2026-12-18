import { planSearches as hiristPlan } from "./hirist";
import { planLinkedinSearches } from "./linkedinGuest";
import { departmentOf as naukriDepartmentOf, planSearches } from "./naukri";
import type { DepartmentOf } from "./naukriBuckets";
import type { SiteSearch } from "./siteListing";

const DEPARTMENTS: Record<string, DepartmentOf> = { naukri: naukriDepartmentOf };

/** The site's department filter for a track (K27, company buckets), or null for a site without one (Hirist). */
export function departmentsOf(site: string): DepartmentOf | null {
  return DEPARTMENTS[site] ?? DEPARTMENTS[site.split("-")[0]] ?? null;
}

/**
 * How each site turns a user's profile into searches (docs/hirist/TDD.md 4.1). Pure, so the bucket planner
 * (modules/sources/reader.ts) and a site's driver (modules/apply/sites/drivers.ts) share it without the planner ever
 * loading a browser. A check's own site ("naukri-smoke") plans as its site.
 */
// `skills`: the candidate's skills (skills.ts candidateShows), for a site that searches by stack (naukri.ts planSearches).
export type SearchInput = { tracks: string[]; currentTitle: string | null; city: string | null; yearsExperience: number | null; skills?: readonly string[] };
export type SearchPlanner = (input: SearchInput, limit: number) => SiteSearch[];

const PLANNERS: Record<string, SearchPlanner> = { naukri: planSearches, hirist: hiristPlan, linkedin: planLinkedinSearches };

export function plannerOf(site: string): SearchPlanner {
  const planner = PLANNERS[site] ?? PLANNERS[site.split("-")[0]];
  if (!planner) throw new Error(`no search planner for ${site}`);
  return planner;
}

export function registerPlanner(site: string, planner: SearchPlanner) {
  PLANNERS[site] = planner;
}
