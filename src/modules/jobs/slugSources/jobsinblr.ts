/**
 * jobsinblr.in (owner, 9 Dec: a friend's site; its owner lets us read its API). Its job API lists, per city, every job
 * with its company and the board it came from ("via"); one job of each company's board gives that job's apply links.
 * We take company names, the board named and the board addresses in those links; never job texts. Every board is then
 * checked on the board's own API (boardSeeds.ts verifySeeds), like any other list's.
 */
const BASE = "https://jobsinblr.in/api/v1/jobs";
// Every city hub jobsinblr has (12 Dec: the 15 after Ahmedabad were missing, about 11,000 listings; Delhi is its own hub
// beside Delhi NCR, and a job on both is read once).
export const JOBSINBLR_CITIES = ["bangalore", "chennai", "delhi-ncr", "gurgaon", "hyderabad", "mumbai", "pune", "noida", "kolkata", "ahmedabad", "delhi", "coimbatore", "jaipur", "indore", "vadodara", "surat", "chandigarh", "lucknow", "bhubaneswar", "nagpur", "mohali", "kochi", "goa", "trivandrum", "mysore"] as const;
// Its job-type lists and its work-from-home list (18 Dec): they hold jobs no city hub lists, because the job is remote, in a
// smaller city or has no city (2,574 we could apply to, 528 of them tech, beside 20,400 on the city hubs).
const JOBSINBLR_TOPICS = ["work-from-home", "software-engineer", "devops", "software-testing", "ai-ml", "data-engineer", "full-stack-developer", "backend-developer", "embedded-engineer", "cyber-security", "it-support", "data-scientist", "data-analyst", "mobile-app-developer", "frontend-developer", "sap", "project-manager", "product-manager", "business-analyst", "sales", "business-development", "digital-marketing", "marketing", "graphic-designer", "content-writer", "ui-ux-designer", "finance", "accountant", "operations", "supply-chain", "hr", "customer-support", "legal", "mechanical-engineer", "electrical-engineer", "healthcare", "teacher", "civil-engineer"] as const;
/** Every list jobsinblr's API pages, by its hub name. A job on several is read once. */
export const JOBSINBLR_HUBS: readonly string[] = [...JOBSINBLR_CITIES.map((city) => `jobs-in-${city}`), ...JOBSINBLR_TOPICS.map((topic) => `${topic}-jobs`)];
const PAGE = 100;
const LANES = 4;

export type JobsinblrCompany = { name: string; slug: string | null; jobs: number; via: Record<string, string> };

async function getJson<T>(url: string): Promise<T | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { headers: { accept: "application/json", "user-agent": "Mozilla/5.0" } });
      if (response.status === 404 || response.status === 410) return null;
      if (response.ok) return (await response.json()) as T;
    } catch {
      // retried below
    }
    await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
  }
  return null;
}

type HubPage = { total: number; pages: number; jobs: Array<{ id: string; company: string; companySlug: string | null; via: string | null }> };

/** Every company on the hubs, with one job id per board it posts through (`via`). */
export async function jobsinblrCompanies(log: (line: string) => void = () => {}): Promise<JobsinblrCompany[]> {
  const companies = new Map<string, JobsinblrCompany>();
  const take = (page: HubPage | null) => {
    for (const job of page?.jobs ?? []) {
      if (!job.company) continue;
      const company = companies.get(job.company) ?? { name: job.company, slug: job.companySlug ?? null, jobs: 0, via: {} };
      company.jobs += 1;
      if (job.via && !company.via[job.via]) company.via[job.via] = job.id;
      companies.set(job.company, company);
    }
  };
  for (const hub of JOBSINBLR_HUBS) {
    const first = await getJson<HubPage>(`${BASE}/hubs/${hub}/jobs?page=1&limit=${PAGE}`);
    if (!first) continue;
    take(first);
    for (let page = 2; page <= first.pages; page += LANES) {
      const numbers = Array.from({ length: LANES }, (_, i) => page + i).filter((n) => n <= first.pages);
      (await Promise.all(numbers.map((n) => getJson<HubPage>(`${BASE}/hubs/${hub}/jobs?page=${n}&limit=${PAGE}`)))).forEach(take);
    }
    log(`jobsinblr: ${hub} ${first.total} jobs, ${companies.size} companies so far`);
  }
  return [...companies.values()];
}

/** The apply links of one job (board addresses among them when the company links its board, not its own site). */
export async function jobsinblrApplyLinks(jobId: string): Promise<string[]> {
  const found = await getJson<{ job?: { applyLinks?: Array<{ link?: string }> }; applyLinks?: Array<{ link?: string }> }>(`${BASE}/${encodeURIComponent(jobId)}/public`);
  const links = found?.job?.applyLinks ?? found?.applyLinks ?? [];
  return links.flatMap((item) => (item.link ? [item.link] : []));
}

const SUFFIXES = /\b(private|pvt|limited|ltd|llp|inc|india|technologies|technology|tech|software|solutions|services|labs|global|group|the|corporation|corp)\b/g;

/** A company's likely board identifiers: its whole name, its name without "Pvt Ltd"-like words, and the site's slug. */
export function jobsinblrGuesses(company: { name: string; slug: string | null }) {
  const plain = company.name.toLowerCase().replace(/&/g, "and").replace(/\(.*?\)/g, " ");
  const guesses = [plain.replace(/[^a-z0-9]/g, ""), plain.replace(SUFFIXES, "").replace(/[^a-z0-9]/g, ""), (company.slug ?? "").replace(/[^a-z0-9]/g, "")];
  return [...new Set(guesses)].filter((guess) => guess.length >= 3);
}
