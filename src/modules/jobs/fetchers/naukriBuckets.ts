import { planSearches, slugPart, type NaukriSearch } from "./naukri";
import type { SearchPlanner } from "./siteSearches";

/**
 * Search buckets for the shared Naukri reader (K14, docs/naukri/TDD.md 13.17): the searches every connected user wants,
 * deduped, so a search many users share is read once a window by our own signed-out reader and its jobs are shared.
 * Pure: profiles in, buckets out, no browser and no database (modules/sources/reader.ts keeps the rows).
 */

/**
 * Years of experience Naukri's filter is asked for: a user's years go to the nearest, so users share a bucket. 0 is
 * Naukri's fresher filter (owner, 11 Dec: "add the fresher searches"): a user with under a year searches it, not 1.
 */
export const EXPERIENCE_BANDS = [0, 1, 3, 6, 10] as const;
const FRESHER_BANDS: readonly number[] = [0, 1];

export type Bucket = { key: string; keyword: string; location: string | null; experience: number | null; department?: number | null };
export type BucketInput = { tracks: string[]; currentTitle: string | null; city: string | null; yearsExperience: number | null; skills?: readonly string[] };
export type PlannedBucket = Bucket & { users: number };

/** The band a number of years belongs to; null (years unknown) stays null, a search with no experience filter. */
export function bandOf(years: number | null): number | null {
  if (years == null || !Number.isFinite(years)) return null;
  const clamped = Math.max(0, years);
  return EXPERIENCE_BANDS.reduce((best, band) => (Math.abs(band - clamped) < Math.abs(best - clamped) ? band : best), EXPERIENCE_BANDS[0]);
}

/** One bucket's identity: what it searches, in words that cannot differ by spelling ("Backend  Developer" = "backend-developer"). */
export function bucketKey(search: Pick<NaukriSearch, "keyword" | "location" | "experience">) {
  return `${slugPart(search.keyword)}|${search.location ? slugPart(search.location) : ""}|${search.experience ?? ""}`;
}

/**
 * How many search pages one bucket may read (7 Dec, owner: more fresher tech jobs). A fresher search (the lowest band)
 * goes deeper (rules fresher_pages_per_bucket) within the same daily page budget; searches are claimed before company
 * buckets, so the company ones take what is left. Paging still stops at a page with nothing new.
 */
export function pagesFor(bucket: { kind: string; experience: number | null }, rules: { pages_per_bucket: number; fresher_pages_per_bucket?: number; company_pages_per_bucket?: number }) {
  // A company's cut (K27: one department, one band) is small: its own page count, one by default.
  if (bucket.kind === "company") return rules.company_pages_per_bucket ?? rules.pages_per_bucket;
  const fresher = bucket.experience != null && FRESHER_BANDS.includes(bucket.experience);
  return fresher && rules.fresher_pages_per_bucket ? rules.fresher_pages_per_bucket : rules.pages_per_bucket;
}

/**
 * The buckets one user's searches fall into, field first as their own run would search them (planSearches). A user in
 * the 1-year band also gets each of their phrases once across India with the fresher filter (owner, 11 Dec): Naukri
 * ranks a 1-year search's first pages with 1-3 and 1-5 year jobs, and a page read is the scarce thing, so the jobs open
 * to freshers come from a search of their own. Beyond `limit`, one per phrase.
 */
export function bucketsOf(input: BucketInput, limit: number, plan: SearchPlanner = planSearches): Bucket[] {
  const seen = new Set<string>();
  const buckets: Bucket[] = [];
  const add = (keyword: string, location: string | null, experience: number | null) => {
    const bucket: Bucket = { key: bucketKey({ keyword, location, experience }), keyword, location, experience };
    if (!seen.has(bucket.key)) {
      seen.add(bucket.key);
      buckets.push(bucket);
    }
  };
  const searches = plan(input, limit);
  for (const search of searches) add(search.keyword, search.location, bandOf(search.experience));
  if (bandOf(input.yearsExperience) === 1) for (const search of searches) add(search.keyword, null, 0);
  return buckets;
}

/**
 * Every user's buckets together, with how many users each serves: the most wanted first, at most `max`. Cost follows the
 * number of distinct buckets, not the number of users.
 */
export function planBuckets(inputs: BucketInput[], options: { perUser: number; max: number; plan?: SearchPlanner }): PlannedBucket[] {
  const planned = new Map<string, PlannedBucket>();
  for (const input of inputs) {
    for (const bucket of bucketsOf(input, options.perUser, options.plan)) {
      const known = planned.get(bucket.key);
      if (known) known.users += 1;
      else planned.set(bucket.key, { ...bucket, users: 1 });
    }
  }
  return [...planned.values()].sort((a, b) => b.users - a.users || a.key.localeCompare(b.key)).slice(0, Math.max(0, options.max));
}

/** Hours between reads of a bucket: the more users it serves, the fresher it is kept (config: `reader_every_hours`). */
export function everyHours(users: number, tiers: ReadonlyArray<{ users: number; hours: number }>) {
  const fitting = tiers.filter((tier) => users >= tier.users).sort((a, b) => b.users - a.users)[0];
  return fitting?.hours ?? Math.max(...tiers.map((tier) => tier.hours), 24);
}

/**
 * Days of postings a read asks for: a bucket read lately only needs the newest, one never read (or long ago) a week. A
 * company's own jobs are fewer and slower to change: a month the first time, a week after.
 */
export function jobAgeFor(lastReadAt: Date | null, now = new Date(), kind: "search" | "company" = "search") {
  if (kind === "company") {
    if (!lastReadAt) return 30;
    return (now.getTime() - lastReadAt.getTime()) / 3_600_000 <= 7 * 24 ? 7 : 30;
  }
  if (!lastReadAt) return 7;
  const hours = (now.getTime() - lastReadAt.getTime()) / 3_600_000;
  return hours <= 72 ? 3 : 7;
}

/** A company name as a search phrase: trailing dots and stray spacing gone ("Kotak Mahindra Bank Ltd.." is "Kotak Mahindra Bank Ltd"). */
export function cleanCompanyName(name: string) {
  return name.replace(/\s+/g, " ").replace(/[.,;:\s]+$/g, "").trim();
}

/** One cut of a company's jobs (K27): the site's department and the years band the connected users want, and how many. */
export type CompanyCut = { department: number | null; experience: number | null; users: number };
/** A site's department for a track (naukri.ts departmentOf); a site without departments has none. */
export type DepartmentOf = (track: string) => number | null;

/**
 * The bucket of one company's own jobs in one cut: searched by its name, no place, with the cut's department and years
 * band (K27, 8 Dec; the name alone, the first design, listed every department's jobs: sales and tax for a tech user).
 * Without a cut (the registry row of a name, or a site without departments) the key is the name alone.
 */
export function companyBucket(name: string, cut: { department: number | null; experience: number | null } = { department: null, experience: null }): Bucket | null {
  const keyword = cleanCompanyName(name);
  const slug = slugPart(keyword);
  if (keyword.length < 2 || !slug) return null;
  const suffix = cut.department == null && cut.experience == null ? "" : `|${cut.department ?? ""}|${cut.experience ?? ""}`;
  return { key: `co|${slug}${suffix}`, keyword, location: null, experience: cut.experience, department: cut.department };
}

/**
 * The cuts the connected users want of any company's jobs: each user's tracks' departments at their years band, deduped
 * with how many users want each, the most wanted first. A site without departments gets one cut, the name alone (its
 * company search takes no years either).
 */
export function companyCuts(inputs: Pick<BucketInput, "tracks" | "yearsExperience">[], departmentOf: DepartmentOf | null): CompanyCut[] {
  if (!departmentOf) return inputs.length > 0 ? [{ department: null, experience: null, users: inputs.length }] : [];
  const cuts = new Map<string, CompanyCut>();
  for (const input of inputs) {
    const experience = bandOf(input.yearsExperience);
    const departments = new Set((input.tracks.length > 0 ? input.tracks : ["software"]).map(departmentOf));
    for (const department of departments) {
      const key = `${department ?? ""}|${experience ?? ""}`;
      const known = cuts.get(key);
      if (known) known.users += 1;
      else cuts.set(key, { department, experience, users: 1 });
    }
  }
  return [...cuts.values()].sort((a, b) => b.users - a.users || (a.department ?? 0) - (b.department ?? 0) || (a.experience ?? 99) - (b.experience ?? 99));
}

/**
 * The companies of every cut, at most `max` in all: the cap is shared among the cuts by how many users want each (largest
 * remainder), so every kind of profile gets its share and none is left out by a tie (8 Dec: four cuts of one user each
 * would otherwise give 1,200 slots to the first two). Each cut takes the first names in the order given (the plan
 * passes the companies that listed most first).
 */
export function planCompanyBuckets(names: string[], cuts: CompanyCut[], max: number): Bucket[] {
  const total = cuts.reduce((sum, cut) => sum + cut.users, 0);
  if (total === 0 || names.length === 0 || max <= 0) return [];
  const room = Math.min(max, names.length * cuts.length);
  const exact = cuts.map((cut) => (room * cut.users) / total);
  const quotas = exact.map((share) => Math.min(names.length, Math.floor(share)));
  let left = room - quotas.reduce((sum, quota) => sum + quota, 0);
  const byRemainder = cuts.map((_, index) => index).sort((a, b) => exact[b] - Math.floor(exact[b]) - (exact[a] - Math.floor(exact[a])) || a - b);
  while (left > 0) {
    let gave = false;
    for (const index of byRemainder) {
      if (left === 0) break;
      if (quotas[index] < names.length) {
        quotas[index] += 1;
        left -= 1;
        gave = true;
      }
    }
    if (!gave) break;
  }
  const planned: Bucket[] = [];
  const seen = new Set<string>();
  cuts.forEach((cut, index) => {
    let taken = 0;
    for (const name of names) {
      if (taken >= quotas[index]) break;
      const bucket = companyBucket(name, cut);
      if (bucket && !seen.has(bucket.key)) {
        seen.add(bucket.key);
        planned.push(bucket);
        taken += 1;
      }
    }
  });
  return planned;
}

const SUFFIX = /\b(?:ltd|limited|pvt|private|inc|llp|llc|corp|corporation|the)\b/g;
const plain = (name: string) => name.toLowerCase().replace(SUFFIX, " ").replace(/[^a-z0-9]+/g, "");

/**
 * Whether a listing's company is the one a company bucket searched for. Naukri's own spelling differs ("Jones Lang
 * LaSalle (JLL)", "FedEx", "Kotak Mahindra Bank"), so one name inside the other counts (when it is four letters or more);
 * a listing kept this way is stored under its own company, so a loose match never mislabels a job.
 */
export function matchesCompany(searched: string, listed: string) {
  const a = plain(searched);
  const b = plain(listed);
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 4 && long.includes(short);
}
