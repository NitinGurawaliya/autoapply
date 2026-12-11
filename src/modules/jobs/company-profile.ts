import { z } from "zod";
import { db } from "@/lib/db";
import { callJson } from "@/lib/llm";

// What we know about a company (Phase C, docs/companies/TDD.md 4.2): Wikidata (CC0) by the company's website, else by
// its exact name with evidence that it is an Indian company; the company's own home page for its description; one or two
// sentences of About written by the model from those two only, never from a job posting. Only this module writes
// EmployerProfile. Page text is never logged or stored; the counts of filled fields are.

const WDQS = "https://query.wikidata.org/sparql";
const USER_AGENT = "WingmanCompanyFacts/1.0 (https://fuckjobboards.mom)";
const BATCH = 50;
const REFRESH_DAYS = 60;
const MISS_DAYS = 30;

export type Facts = {
  wikidataId: string | null;
  description: string | null;
  industry: string | null;
  hq: string | null;
  founded: number | null;
  size: string | null;
  listed: string | null;
};
type Binding = Record<string, { value: string } | undefined>;

/** The ways a website is written on Wikidata (P856): https or http, with or without www and the last slash. */
export function siteVariants(domain: string): string[] {
  return ["https://www.", "https://", "http://www.", "http://"].flatMap((prefix) => [`${prefix}${domain}`, `${prefix}${domain}/`]);
}

/** "registrable domain" of a P856 address: "https://www.infosys.com/" → "infosys.com". */
export function domainOf(site: string): string {
  return site.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "").toLowerCase();
}

/** An employee count as a band (docs/companies/TDD.md 4.1). */
export function sizeBand(employees: number | null): string | null {
  if (employees == null || !Number.isFinite(employees) || employees <= 0) return null;
  if (employees <= 10) return "1-10";
  if (employees <= 50) return "11-50";
  if (employees <= 200) return "51-200";
  if (employees <= 1000) return "201-1K";
  if (employees <= 5000) return "1K-5K";
  if (employees <= 10000) return "5K-10K";
  return "10K+";
}

const EXCHANGES: Array<[RegExp, string]> = [
  [/^national stock exchange of india$/i, "NSE"],
  [/^bombay stock exchange$/i, "BSE"],
  [/^new york stock exchange$/i, "NYSE"],
  [/^nasdaq/i, "Nasdaq"],
  [/^london stock exchange$/i, "LSE"],
  [/^tokyo stock exchange$/i, "TSE"],
  [/^euronext/i, "Euronext"],
  [/^frankfurt stock exchange$/i, "FWB"],
];

/** One listing, Indian exchanges first: "NSE: INFY". A ticker that is only digits (BSE's codes) is left out. */
export function pickListing(listings: Array<{ exchange: string; ticker: string | null }>): string | null {
  const named = listings.map((listing) => {
    const short = EXCHANGES.find(([pattern]) => pattern.test(listing.exchange))?.[1] ?? listing.exchange;
    return { short, ticker: listing.ticker && !/^\d+$/.test(listing.ticker) ? listing.ticker : null };
  });
  const order = ["NSE", "BSE", "NYSE", "Nasdaq"];
  named.sort((a, b) => (order.indexOf(a.short) + 1 || 99) - (order.indexOf(b.short) + 1 || 99) || Number(Boolean(b.ticker)) - Number(Boolean(a.ticker)));
  const best = named[0];
  if (!best) return null;
  return best.ticker ? `${best.short}: ${best.ticker}` : best.short;
}

/**
 * "software industry" → "Software": of an item's industries, the one most Wikipedias write about (the plainest, the
 * best known: "Financial technology" over "Economics of banking"), then the shortest.
 */
export function pickIndustry(industries: Array<{ label: string; links: number }>): string | null {
  const best = new Map<string, number>();
  for (const { label, links } of industries) {
    const clean = label.replace(/\s+industry$/i, "").trim();
    if (clean.length > 1 && !/^Q\d+$/.test(clean)) best.set(clean, Math.max(best.get(clean) ?? 0, links));
  }
  const ranked = [...best].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]));
  const first = ranked[0]?.[0];
  return first ? first[0]!.toUpperCase() + first.slice(1) : null;
}

/** The legal ending a name may carry on our side and not on Wikidata's: "Infosys Limited" → "Infosys". */
export function bareName(name: string): string {
  return name
    .replace(/\s*\(.*?\)\s*$/, "")
    .replace(/[,.]?\s+(private limited|pvt\.? ltd\.?|pvt|limited|ltd\.?|llp|inc\.?|corp\.?|corporation|plc|gmbh)$/i, "")
    .trim();
}

/** All the rows of one item folded into its facts; how many facts it has decides between items. */
export function foldItem(id: string, rows: Binding[]): Facts & { filled: number; employees: number; links: number } {
  const all = (key: string) => [...new Set(rows.map((row) => row[key]?.value).filter((value): value is string => Boolean(value)))];
  const years = all("inc").map((value) => Number(value.replace(/^\+/, "").slice(0, 4))).filter((year) => year > 1500 && year <= new Date().getFullYear());
  const employees = Math.max(0, ...all("emp").map(Number).filter(Number.isFinite));
  const listings = new Map<string, { exchange: string; ticker: string | null }>();
  for (const row of rows) {
    const exchange = row.exL?.value;
    if (exchange) listings.set(`${exchange}|${row.tick?.value ?? ""}`, { exchange, ticker: row.tick?.value ?? null });
  }
  const facts: Facts = {
    wikidataId: id,
    description: all("desc")[0] ?? null,
    industry: pickIndustry(rows.filter((row) => row.indL).map((row) => ({ label: row.indL!.value, links: Number(row.indLinks?.value ?? 0) }))),
    hq: all("hqL").filter((label) => !/^Q\d+$/.test(label)).sort()[0] ?? null,
    founded: years.length ? Math.min(...years) : null,
    size: sizeBand(employees || null),
    listed: pickListing([...listings.values()]),
  };
  const filled = [facts.description, facts.industry, facts.hq, facts.founded, facts.size, facts.listed].filter((value) => value != null).length;
  return { ...facts, filled, employees, links: Math.max(0, ...rows.map((row) => Number(row.links?.value ?? 0))) };
}

const DETAILS = `
 OPTIONAL { ?item wikibase:sitelinks ?links }
 OPTIONAL { ?item schema:description ?desc FILTER(lang(?desc) = "en") }
 OPTIONAL { ?item wdt:P452 ?ind . ?ind rdfs:label ?indL FILTER(lang(?indL) = "en") . ?ind wikibase:sitelinks ?indLinks }
 OPTIONAL { ?item wdt:P159 ?hq . ?hq rdfs:label ?hqL FILTER(lang(?hqL) = "en") }
 OPTIONAL { ?item wdt:P571 ?inc }
 OPTIONAL { ?item wdt:P1128 ?emp }
 OPTIONAL { ?item p:P414 ?st . ?st ps:P414 ?ex . ?ex rdfs:label ?exL FILTER(lang(?exL) = "en") . OPTIONAL { ?st pq:P249 ?tick } }`;

let lastQuery = 0;
/** One SPARQL query, at most one a second (Wikidata's query service asks for gentle clients). */
async function sparql(query: string): Promise<Binding[]> {
  const wait = lastQuery + 1100 - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastQuery = Date.now();
  const response = await fetch(WDQS, {
    method: "POST",
    headers: { "user-agent": USER_AGENT, accept: "application/sparql-results+json", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ query }).toString(),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`wikidata ${response.status}`);
  const body = (await response.json()) as { results: { bindings: Binding[] } };
  return body.results.bindings;
}

const iri = (value: string) => `<${value.replace(/[<>"\s{}|\\^`]/g, "")}>`;
const literal = (value: string) => `"${value.replace(/["\\\n\r]/g, " ")}"@en`;

/** The best item for each domain (the one with the most facts, then the most people). */
export async function factsByDomain(domains: string[]): Promise<Map<string, Facts>> {
  const out = new Map<string, Facts>();
  if (domains.length === 0) return out;
  const rows = await sparql(`SELECT ?item ?site ?links ?desc ?indL ?indLinks ?hqL ?inc ?emp ?exL ?tick WHERE {
 VALUES ?site { ${domains.flatMap(siteVariants).map(iri).join(" ")} } ?item wdt:P856 ?site .${DETAILS}
}`);
  return bestPer(rows, (row) => domainOf(row.site!.value));
}

// What makes an item a company: one of these classes, or facts only a company has (an industry, staff, a listing).
const COMPANY_CLASSES = new Set(["Q4830453", "Q783794", "Q891723", "Q6881511", "Q658255", "Q167037", "Q1589009", "Q219577", "Q18388277", "Q1058914", "Q22687", "Q1331793", "Q210167", "Q15265344", "Q2005696", "Q1137109", "Q431289"]);

// A company this well known (Wikipedias in this many languages) needs no India evidence: "Capgemini" is Capgemini.
const WELL_KNOWN_LINKS = 25;

/**
 * By exact name or alias (or the name without its legal ending): only items that are companies, with India in their country or
 * HQ unless they are well known. When several answer to a name, the best known wins only if it is far better known
 * (three times the links of the next); otherwise the name is not a match.
 */
export async function factsByName(names: string[]): Promise<Map<string, Facts>> {
  if (names.length === 0) return new Map();
  const asked = new Map<string, string>();
  // Wikidata often labels a company with its legal ending ("Infosys limited", Q26989): ask for those spellings too.
  for (const name of names) {
    const bare = bareName(name);
    for (const variant of new Set([name, bare, `${bare} Limited`, `${bare} limited`, `${bare} Ltd`, `${bare} Inc.`])) if (bare.length >= 3 && !asked.has(variant)) asked.set(variant, name);
  }
  const rows = await sparql(`SELECT ?item ?name ?type ?india ?links ?desc ?indL ?indLinks ?hqL ?inc ?emp ?exL ?tick WHERE {
 VALUES ?name { ${[...asked.keys()].map(literal).join(" ")} } ?item rdfs:label|skos:altLabel ?name .
 OPTIONAL { { ?item wdt:P17 wd:Q668 } UNION { ?item wdt:P159/wdt:P17 wd:Q668 } BIND(true AS ?india) }
 OPTIONAL { ?item wdt:P31 ?type }${DETAILS}
}`);
  const companies = rows.filter((row) => {
    const type = row.type?.value.split("/").pop() ?? "";
    const company = COMPANY_CLASSES.has(type) || row.indL || row.emp || row.exL;
    return company && (row.india || Number(row.links?.value ?? 0) >= WELL_KNOWN_LINKS);
  });
  const items = new Set(companies.map((row) => row.item!.value));
  const kept = rows.filter((row) => items.has(row.item!.value));
  return bestPer(kept, (row) => asked.get(row.name!.value) ?? row.name!.value, 3);
}

/** The best item for each key: the best known, then the one with the most facts. `margin`: the best must have that many times the next one's links, or the key has no match. */
function bestPer(rows: Binding[], keyOf: (row: Binding) => string, margin = 0): Map<string, Facts> {
  const groups = new Map<string, Map<string, Binding[]>>();
  for (const row of rows) {
    const key = keyOf(row);
    const id = row.item!.value.split("/").pop()!;
    const items = groups.get(key) ?? new Map<string, Binding[]>();
    items.set(id, [...(items.get(id) ?? []), row]);
    groups.set(key, items);
  }
  const out = new Map<string, Facts>();
  for (const [key, items] of groups) {
    const folded = [...items].map(([id, itemRows]) => foldItem(id, itemRows)).sort((a, b) => b.links - a.links || b.filled - a.filled || b.employees - a.employees);
    const [top, next] = folded;
    if (margin && next && top!.links < margin * Math.max(1, next.links)) continue;
    if (top && top.filled > 0) {
      out.set(key, { wikidataId: top.wikidataId, description: top.description, industry: top.industry, hq: top.hq, founded: top.founded, size: top.size, listed: top.listed });
    }
  }
  return out;
}

/** Whether robots.txt lets any crawler read the home page. A robots.txt that can't be read allows it (the convention). */
export function robotsAllowsHome(robots: string): boolean {
  let applies = false;
  let blocked = false;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const [field, ...rest] = line.split(":");
    const value = rest.join(":").trim();
    if (/^user-agent$/i.test(field ?? "")) applies = value === "*" || /wingman/i.test(value);
    else if (applies && /^disallow$/i.test(field ?? "") && value === "/") blocked = true;
  }
  return !blocked;
}

/** The home page's own description (meta description or og:description), one GET of 5 s, robots.txt honoured. */
export async function siteDescription(domain: string): Promise<string | null> {
  const get = (url: string) => fetch(url, { headers: { "user-agent": USER_AGENT, accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(5000) });
  try {
    const robots = await get(`https://${domain}/robots.txt`).then((response) => (response.ok ? response.text() : "")).catch(() => "");
    if (!robotsAllowsHome(robots)) return null;
    const response = await get(`https://${domain}/`);
    if (!response.ok || !/html/i.test(response.headers.get("content-type") ?? "")) return null;
    const html = (await response.text()).slice(0, 200_000);
    return metaDescription(html);
  } catch {
    return null;
  }
}

/** A page's description from its <meta> tags, entities decoded, at most 400 characters. */
export function metaDescription(html: string): string | null {
  const tags = html.match(/<meta\b[^>]*>/gi) ?? [];
  for (const wanted of ["description", "og:description"]) {
    for (const tag of tags) {
      const key = /\b(?:name|property)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
      const content = /\bcontent\s*=\s*"([^"]*)"|\bcontent\s*=\s*'([^']*)'/i.exec(tag);
      const text = (content?.[1] ?? content?.[2] ?? "")
        .replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
      if (key === wanted && text.length >= 20) return text.slice(0, 400);
    }
  }
  return null;
}

const About = z.object({ about: z.string().max(260).nullable() });

/** One or two plain sentences on what the company does, from its own description and Wikidata's only. */
export async function writeAbout(input: { name: string; wikidata: string | null; site: string | null; industry: string | null; hq: string | null }): Promise<string | null> {
  if (!input.wikidata && !input.site) return null;
  const system = `You write the About line on a company's page in a job app: one or two short, plain sentences saying what the company does and for whom.
Use only the facts given. No praise, no slogans, no claims about culture, size or growth that are not given, no "leading" or "innovative". Present tense. At most 200 characters.
If the facts do not say what the company does, answer {"about": null}.`;
  const user = JSON.stringify({ company: input.name, wikidata_description: input.wikidata, website_description: input.site, industry: input.industry, headquarters: input.hq });
  const result = await callJson(About, system, user, { cacheKey: `company-about:${input.name}:${input.wikidata ?? ""}:${(input.site ?? "").slice(0, 80)}` }).catch(() => ({ about: null }));
  const about = result.about?.replace(/\s+/g, " ").trim() ?? null;
  return about && about.length >= 20 ? about : null;
}

type Pending = { id: string; name: string; domain: string | null };

/** Employers to read next: the ones with the most open jobs (any source) first, never read or due again. */
export async function dueEmployers(limit: number, minJobs = 1, slugs: string[] = []): Promise<Pending[]> {
  // Named companies (the run script's --slug): read now, due or not, unless the owner has set them.
  if (slugs.length > 0) {
    return db.$queryRaw<Pending[]>`
      SELECT e.id, e.name, e.domain FROM "Employer" e LEFT JOIN "EmployerProfile" p ON p."employerId" = e.id
      WHERE e.slug = ANY(${slugs}::text[]) AND coalesce((p.sources ->> 'owner')::boolean, false) = false LIMIT ${limit}`;
  }
  return db.$queryRaw<Pending[]>`
    SELECT e.id, e.name, e.domain FROM "Employer" e LEFT JOIN "EmployerProfile" p ON p."employerId" = e.id
    WHERE e."openJobs" + e."privateJobs" >= ${minJobs}
      AND coalesce((p.sources ->> 'owner')::boolean, false) = false
      AND (p."employerId" IS NULL
        OR p."checkedAt" < now() - make_interval(days => ${REFRESH_DAYS}::int)
        OR (p."wikidataId" IS NULL AND p.about IS NULL AND p."checkedAt" < now() - make_interval(days => ${MISS_DAYS}::int)))
    ORDER BY e."openJobs" + e."privateJobs" DESC, e.id
    LIMIT ${limit}`;
}

async function mapLimit<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const at = next++;
      out[at] = await run(items[at]!);
    }
  }));
  return out;
}

export type FactsRun = { read: number; wikidata: number; byName: number; site: number; about: number; industry: number; hq: number; founded: number; size: number; listed: number };

/** Read and write the facts of up to `limit` due employers, 50 at a time. Counts only in the result, never text. */
export async function readCompanyFacts(options: { limit: number; minJobs?: number; slugs?: string[]; log?: (line: string) => void }): Promise<FactsRun> {
  const run: FactsRun = { read: 0, wikidata: 0, byName: 0, site: 0, about: 0, industry: 0, hq: 0, founded: 0, size: 0, listed: 0 };
  const due = await dueEmployers(options.limit, options.minJobs ?? 1, options.slugs);
  for (let at = 0; at < due.length; at += BATCH) {
    const batch = due.slice(at, at + BATCH);
    const withDomain = batch.filter((employer) => employer.domain);
    const byDomain = await factsByDomain(withDomain.map((employer) => employer.domain!)).catch(() => new Map<string, Facts>());
    const unmatched = batch.filter((employer) => !(employer.domain && byDomain.has(employer.domain)));
    const byName = await factsByName(unmatched.map((employer) => employer.name)).catch(() => new Map<string, Facts>());
    const rows = await mapLimit(batch, 4, async (employer) => {
      const fromDomain = employer.domain ? byDomain.get(employer.domain) : undefined;
      const facts = fromDomain ?? byName.get(employer.name) ?? null;
      const site = employer.domain ? await siteDescription(employer.domain) : null;
      const about = await writeAbout({ name: employer.name, wikidata: facts?.description ?? null, site, industry: facts?.industry ?? null, hq: facts?.hq ?? null });
      const sources = { facts: fromDomain ? "wikidata:website" : facts ? "wikidata:name" : null, about: about ? [facts?.description ? "wikidata" : null, site ? "website" : null].filter(Boolean) : null };
      return { employer, facts, site: Boolean(site), about, sources };
    });
    for (const { employer, facts, site, about, sources } of rows) {
      await db.$executeRaw`
        INSERT INTO "EmployerProfile" ("employerId", about, industry, hq, founded, size, listed, website, "wikidataId", sources, "checkedAt")
        VALUES (${employer.id}, ${about}, ${facts?.industry ?? null}, ${facts?.hq ?? null}, ${facts?.founded ?? null}, ${facts?.size ?? null},
                ${facts?.listed ?? null}, ${employer.domain}, ${facts?.wikidataId ?? null}, ${JSON.stringify(sources)}::jsonb, now())
        ON CONFLICT ("employerId") DO UPDATE SET about = EXCLUDED.about, industry = EXCLUDED.industry, hq = EXCLUDED.hq,
          founded = EXCLUDED.founded, size = EXCLUDED.size, listed = EXCLUDED.listed, website = EXCLUDED.website,
          "wikidataId" = EXCLUDED."wikidataId", sources = EXCLUDED.sources, "checkedAt" = now()
        WHERE coalesce(("EmployerProfile".sources ->> 'owner')::boolean, false) = false`;
      run.read += 1;
      if (facts) run.wikidata += 1;
      if (facts && !(employer.domain && byDomain.has(employer.domain))) run.byName += 1;
      if (site) run.site += 1;
      if (about) run.about += 1;
      if (facts?.industry) run.industry += 1;
      if (facts?.hq) run.hq += 1;
      if (facts?.founded) run.founded += 1;
      if (facts?.size) run.size += 1;
      if (facts?.listed) run.listed += 1;
    }
    options.log?.(`company-profile ${JSON.stringify(run)}`);
  }
  return run;
}

export type CompanyProfile = { about: string | null; industry: string | null; hq: string | null; founded: number | null; size: string | null; listed: string | null; website: string | null };

/** What a company page shows about the company; null when it has not been read. */
export async function companyProfile(employerId: string): Promise<CompanyProfile | null> {
  const [row] = await db.$queryRaw<CompanyProfile[]>`
    SELECT about, industry, hq, founded, size, listed, website FROM "EmployerProfile" WHERE "employerId" = ${employerId}`;
  return row ?? null;
}

/** The same, by the employer's slug (the job page's "More at", C6). */
export async function companyProfileBySlug(slug: string): Promise<CompanyProfile | null> {
  const [row] = await db.$queryRaw<CompanyProfile[]>`
    SELECT p.about, p.industry, p.hq, p.founded, p.size, p.listed, p.website
    FROM "EmployerProfile" p JOIN "Employer" e ON e.id = p."employerId" WHERE e.slug = ${slug}`;
  return row ?? null;
}
