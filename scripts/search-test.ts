// Q3 (docs/search/TDD.md 4.2-4.3, 7): searchJobs on throwaway rows (filters, counts that leave out their own filter,
// Naukri listed only signed in, paging, a misspelt company), then 50 searches on production data timed by the
// database (EXPLAIN ANALYZE; p95 under 300 ms). Throwaway rows are deleted at the end.
//   npx tsx scripts/search-test.ts [--no-latency]
import { db } from "../src/lib/db";
import { DEFAULT_SEARCH, parseSearchParams, searchHref, toggleCity, type SearchParams } from "../src/lib/search-url";
import { explainSearch, plainSnippet, searchJobs, suggestEmployers } from "../src/modules/jobs/search";

let failed = 0;
function ok(name: string, pass: boolean, detail = "") {
  if (!pass) failed += 1;
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const SIGNED_IN = { userId: "search-test" };
const p = (change: Partial<SearchParams>): SearchParams => ({ ...DEFAULT_SEARCH, ...change });
const count = (options: Array<{ key: string; count: number }> | undefined, key: string) => options?.find((option) => option.key === key)?.count ?? 0;

async function fixtures(stamp: number) {
  const token = `qzs${stamp}`;
  const employer = await db.employer.create({ data: { slug: `qzemployer${stamp}`, name: `Qzemployer${stamp} Technologies`, nameKey: `qzemployer${stamp} technologies` } });
  const gh = await db.company.create({ data: { source: "greenhouse", slug: `qzs-gh-${stamp}`, name: "Qzs Greenhouse", active: false, employerId: employer.id } });
  const gh2 = await db.company.create({ data: { source: "greenhouse", slug: `qzs-gh2-${stamp}`, name: "Qzs Other", active: false } });
  const nk = await db.company.create({ data: { source: "naukri", slug: `qzs-nk-${stamp}`, name: "Qzs Naukri", active: false } });
  const now = Date.now();
  const day = 86_400_000;
  const base = { country: "IN", remoteType: "onsite", eligibility: "india", applyUrl: "https://example.com/job", fetchedAt: new Date(now), raw: {} };
  type Row = { source: string; companyId: string; title: string; location: string; cities: string[]; department: string; experienceMin: number; postedAt: Date; salaryMin?: number; skills?: string[] };
  const rows: Row[] = [
    { source: "greenhouse", companyId: gh.id, title: `${token} Python Developer`, location: "Bengaluru", cities: ["bengaluru"], department: "engineering", experienceMin: 2, postedAt: new Date(now), salaryMin: 1_800_000, skills: ["Python", "Django"] },
    { source: "greenhouse", companyId: gh2.id, title: `${token} Data Engineer`, location: "Pune", cities: ["pune"], department: "data", experienceMin: 6, postedAt: new Date(now - 10 * day), skills: ["Spark"] },
    { source: "naukri", companyId: nk.id, title: `${token} Backend Engineer`, location: "Bengaluru", cities: ["bengaluru", "remote"], department: "engineering", experienceMin: 4, postedAt: new Date(now) },
    ...Array.from({ length: 21 }, (_, i): Row => ({ source: "greenhouse", companyId: gh2.id, title: `${token} Support Associate ${i}`, location: "Hyderabad", cities: ["hyderabad"], department: "operations", experienceMin: 0, postedAt: new Date(now - (i + 1) * 3600_000) })),
  ];
  for (const [i, row] of rows.entries()) {
    const { cities, department, skills, ...data } = row;
    // The trigger fills `search` from the title and skills; cities and department as storeJobs writes them.
    const job = await db.job.create({ data: { ...base, ...data, skills: skills ?? [], externalId: `${token}-${i}`, description: `A throwaway job for the search test. ${token}` } });
    await db.$executeRaw`UPDATE "Job" SET cities = ${cities}::text[], department = ${department} WHERE id = ${job.id}`;
  }
  return { token, employer, companies: [gh.id, gh2.id, nk.id] };
}

async function behaviour() {
  const stamp = Date.now();
  const { token, employer, companies } = await fixtures(stamp);
  try {
    const out = await searchJobs(p({ q: token }), null);
    ok("signed out: counts include Naukri", out.facets?.total === 24, `total ${out.facets?.total}`);
    ok("signed out: no Naukri listing", out.results.every((job) => job.source !== "naukri"), `${out.results.length} listed`);
    ok("signed out: listable leaves Naukri out", out.listable === 23, `listable ${out.listable}`);
    ok("signed out: one page of 20", out.results.length === 20 && out.lastPage === 1);
    const outPage2 = await searchJobs(p({ q: token, page: 2 }), null);
    ok("signed out: page 2 is page 1", outPage2.page === 1);

    const inn = await searchJobs(p({ q: token, sort: "new" }), SIGNED_IN);
    ok("signed in: Naukri listed", inn.results.some((job) => job.source === "naukri"));
    ok("signed in: two pages", inn.lastPage === 2, `lastPage ${inn.lastPage}`);
    const inPage2 = await searchJobs(p({ q: token, sort: "new", page: 2 }), SIGNED_IN);
    ok("signed in: page 2 has the rest", inPage2.results.length === 4, `${inPage2.results.length}`);
    const seen = new Set([...inn.results, ...inPage2.results].map((job) => job.id));
    ok("signed in: pages do not overlap", seen.size === 24);

    const city = await searchJobs(p({ q: token, cities: ["bengaluru"] }), SIGNED_IN);
    ok("city filter", city.facets?.total === 2 && city.results.length === 2, `total ${city.facets?.total}`);
    ok("city counts leave the city filter out", count(city.facets?.cities, "hyderabad") === 21 && count(city.facets?.cities, "pune") === 1, JSON.stringify(city.facets?.cities.slice(0, 4)));
    ok("other counts keep the city filter", count(city.facets?.fields, "operations") === 0 && count(city.facets?.fields, "engineering") === 2);
    ok("two cities: either", (await searchJobs(p({ q: token, cities: ["bengaluru", "pune"] }), SIGNED_IN)).facets?.total === 3);

    const exp = await searchJobs(p({ q: token, exp: "1-3" }), SIGNED_IN);
    ok("experience band", exp.facets?.total === 1 && exp.results[0]?.title.includes("Python"), `total ${exp.facets?.total}`);
    ok("experience counts leave their filter out", count(exp.facets?.exp, "0-1") === 21 && count(exp.facets?.exp, "5-10") === 1);
    ok("field", (await searchJobs(p({ q: token, field: "data" }), SIGNED_IN)).facets?.total === 1);
    const recent = await searchJobs(p({ q: token, days: 3 }), SIGNED_IN);
    ok("posted in 3 days", recent.facets?.total === 23, `total ${recent.facets?.total}`);
    ok("posted counts", count(recent.facets?.days, "7") === 23);
    ok("pay stated", (await searchJobs(p({ q: token, pay: true }), SIGNED_IN)).facets?.total === 1);
    ok("remote", (await searchJobs(p({ q: token, remote: true }), SIGNED_IN)).facets?.total === 1);
    const company = await searchJobs(p({ q: token, employer: employer.slug }), SIGNED_IN);
    ok("company", company.facets?.total === 1 && company.employer?.name === employer.name, `total ${company.facets?.total}`);
    ok("company counts", count(inn.facets?.employers, employer.slug) === 1);

    const best = await searchJobs(p({ q: `${token} python` }), SIGNED_IN);
    ok("words: all must match", best.facets?.total === 1 && best.results[0]?.title.includes("Python"));
    const none = await searchJobs(p({ q: token, cities: ["coimbatore"] }), SIGNED_IN);
    ok("no results, the wider search counted", none.facets?.total === 0 && none.facets?.wider.cities === 24);

    const suggested = await suggestEmployers(`qzemplyer${stamp} technologies`);
    ok("a misspelt company is found", suggested[0]?.slug === employer.slug, suggested.map((item) => item.name).join(", "));
  } finally {
    await db.job.deleteMany({ where: { externalId: { startsWith: token } } });
    await db.company.deleteMany({ where: { id: { in: companies } } });
    await db.employer.delete({ where: { id: employer.id } });
  }
}

// 50 searches people make: roles and skills, cities, filters, words with no city, and empty ones.
function latencySearches(): Array<{ params: SearchParams; signedIn: boolean }> {
  const roles = ["python developer", "data engineer", "react", "java developer", "devops engineer", "business analyst", "sales", "accountant", "product manager", "machine learning", "qa automation", "hr recruiter", "customer support", "sap", "android developer"];
  const cities = ["bengaluru", "pune", "hyderabad", "mumbai", "delhi-ncr", "chennai"];
  const list: Array<{ params: SearchParams; signedIn: boolean }> = [];
  roles.forEach((q, i) => {
    list.push({ params: p({ q }), signedIn: i % 2 === 0 });
    list.push({ params: p({ q, cities: [cities[i % cities.length]] }), signedIn: i % 2 === 1 });
  });
  roles.slice(0, 8).forEach((q, i) => list.push({ params: p({ q, exp: (["0-1", "1-3", "3-5", "5-10"] as const)[i % 4], days: 7, page: 2 }), signedIn: true }));
  cities.forEach((city) => list.push({ params: p({ cities: [city] }), signedIn: false }));
  list.push({ params: p({}), signedIn: false }, { params: p({ field: "engineering" }), signedIn: true }, { params: p({ pay: true }), signedIn: false });
  list.push({ params: p({ employer: "infosys" }), signedIn: true }, { params: p({ q: "engineer" }), signedIn: true }, { params: p({ q: "manager", sort: "new" }), signedIn: false });
  return list.slice(0, 50);
}

async function latency() {
  const searches = latencySearches();
  // A round trip from here, for scale: production runs beside the database (Vercel iad1, Neon us-east-2).
  const trips: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    const t = Date.now();
    await db.$queryRaw`SELECT 1`;
    trips.push(Date.now() - t);
  }
  const times: number[] = [];
  for (const { params, signedIn } of searches) {
    const { facetsMs, resultsMs } = await explainSearch(params, signedIn ? SIGNED_IN : null);
    times.push(Math.max(facetsMs, resultsMs));
  }
  const sorted = [...times].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
  const slowest = searches.map((search, i) => ({ ...search, ms: times[i] })).sort((a, b) => b.ms - a.ms).slice(0, 3);
  console.log(`latency: ${times.length} searches, database time p50 ${at(0.5).toFixed(0)} ms, p95 ${at(0.95).toFixed(0)} ms, max ${at(1).toFixed(0)} ms; a round trip from here ${trips.sort((a, b) => a - b)[2]} ms`);
  for (const item of slowest) console.log(`  slowest: ${item.ms.toFixed(0)} ms ${JSON.stringify({ q: item.params.q, cities: item.params.cities, exp: item.params.exp, employer: item.params.employer })}`);
  ok("p95 under 300 ms", at(0.95) < 300, `${at(0.95).toFixed(0)} ms`);
}

/** The address and back: every filter survives, defaults stay out, junk is dropped. Pure. */
function addresses() {
  const full = p({ q: "python developer", cities: ["bengaluru", "pune"], exp: "3-5", field: "data", role: "backend", employer: "infosys", days: 3, pay: true, remote: true, sort: "new", page: 4 });
  const href = searchHref(full);
  const back = parseSearchParams(Object.fromEntries(new URL(href, "https://x.test").searchParams));
  ok("address round trip", JSON.stringify(back) === JSON.stringify(full), href);
  ok("defaults stay out of the address", searchHref(DEFAULT_SEARCH) === "/search");
  const junk = parseSearchParams({ q: `  ${"a".repeat(200)}  `, city: "bengaluru,atlantis,BENGALURU", exp: "7", field: "astrology", role: "wizard", company: "Bad Slug!", days: "5", page: "999" });
  ok("junk is dropped", junk.q.length === 80 && junk.cities.join() === "bengaluru" && !junk.exp && !junk.field && !junk.role && !junk.employer && junk.days === 0 && junk.page === 50);
  ok("a post's snippet is plain text", plainSnippet("<p>Build&#xa0;APIs &amp; <b>ship</b>&#9999999; **fast**</p>") === "Build APIs & ship fast");
  const toggled = toggleCity(toggleCity(p({ page: 3 }), "pune"), "pune");
  ok("a city toggles off, back to page 1", toggled.cities.length === 0 && toggled.page === 1);
  ok("a landing page leaves its own filters out", searchHref(p({ q: "python developer", cities: ["bengaluru"], days: 7 }), "/search/python-developer-jobs-in-bengaluru", { q: true, cities: true }) === "/search/python-developer-jobs-in-bengaluru?days=7");
}

async function main() {
  addresses();
  await behaviour();
  if (!process.argv.includes("--no-latency")) await latency();
  console.log(failed === 0 ? "PASS search-test" : `FAIL search-test (${failed})`);
  await db.$disconnect();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error(error);
  await db.$disconnect();
  process.exit(1);
});
