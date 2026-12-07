/**
 * startuparena.gg's Indian city maps (owner, 8 Dec; lists.ts "startuparena"). Each `/<city>/map` page carries the city's
 * companies in its own data: name, office, and how many jobs it lists. Only the names (and the site's slug, a second
 * spelling) are taken; the site's company pages and /api/ are not read. Measured 8 Dec: 1,353 companies in six cities,
 * 1,036 already on a board we read.
 */

const SITE = "https://startuparena.gg";
const AGENT = "Mozilla/5.0 (compatible; WingmanBot/1.0; +https://fuckjobboards.mom)";
export const ARENA_CITIES = ["bangalore", "mumbai", "hyderabad", "delhi", "chennai", "gurgaon"] as const;

export type ArenaCompany = { slug: string; name: string; jobs: number; cities: string[] };

/** Every company on the cities' maps, once each (a company in two cities keeps its larger job count). */
export async function startupArenaCompanies(log: (line: string) => void = () => {}) {
  const bySlug = new Map<string, ArenaCompany>();
  for (const city of ARENA_CITIES) {
    const response = await fetch(`${SITE}/${city}/map`, { headers: { "user-agent": AGENT }, signal: AbortSignal.timeout(60_000) });
    if (!response.ok) {
      log(`startuparena ${city}: ${response.status}`);
      continue;
    }
    // The page's data is a JSON string inside a script: quotes come escaped.
    const html = (await response.text()).replace(/\\"/g, '"');
    const start = html.indexOf('"companies":[');
    let count = 0;
    for (const match of html.slice(start).matchAll(/\{"slug":"([^"]+)","name":"([^"]*)"[\s\S]*?"jobCount":(\d+)/g)) {
      const [, slug, name, jobs] = match;
      const known = bySlug.get(slug);
      if (known) {
        if (!known.cities.includes(city)) known.cities.push(city);
        known.jobs = Math.max(known.jobs, Number(jobs));
      } else {
        bySlug.set(slug, { slug, name: name.replace(/\\u0026/g, "&"), jobs: Number(jobs), cities: [city] });
        count += 1;
      }
    }
    log(`startuparena ${city}: ${count} new companies`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  return [...bySlug.values()];
}

const SUFFIXES = /\b(private|pvt|limited|ltd|llp|inc|india|technologies|technology|tech|software|solutions|services|labs|global|group|the|corporation|corp)\b/g;

/** A company's likely board identifiers: its whole name, its name without "Pvt Ltd"-like words, and the site's slug. */
export function arenaGuesses(company: ArenaCompany) {
  const plain = (text: string) => text.toLowerCase().replace(/&/g, "and").replace(/\(.*?\)/g, " ");
  const guesses = [plain(company.name).replace(/[^a-z0-9]/g, ""), plain(company.name).replace(SUFFIXES, "").replace(/[^a-z0-9]/g, ""), company.slug.replace(/[^a-z0-9]/g, "")];
  return [...new Set(guesses)].filter((guess) => guess.length >= 3);
}
