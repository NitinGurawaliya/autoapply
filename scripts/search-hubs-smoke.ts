// The search landing pages over HTTP (src/app/search/[hub], docs/search/TDD.md 4.5, Q6): every hub in the lists renders
// signed out with its title, count and ItemList data, is indexed only with enough jobs, and the sitemap lists exactly the
// indexed ones. Reads only. Start the app first, then:
//   BASE=http://localhost:3000 npx tsx scripts/search-hubs-smoke.ts
import { db } from "../src/lib/db";
import { allHubs, HUB_MIN_JOBS, hubOf, hubParams } from "../src/lib/search-hubs";
import { hubCountKey, hubCounts } from "../src/modules/jobs/search";

const BASE = (process.env.BASE ?? "http://localhost:3000").replace(/\/$/, "");
const PARALLEL = 6;
let failed = 0;
function ok(name: string, pass: boolean, detail = "") {
  if (!pass) failed += 1;
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}
async function get(path: string) {
  const response = await fetch(`${BASE}${path}`, { headers: { "user-agent": "search-hubs-smoke" } });
  return { status: response.status, body: (await response.text()).replace(/<!-- -->/g, "") };
}

async function main() {
  const hubs = allHubs();
  ok("every hub's address reads back as its filters", hubs.every(({ hub, params }) => hubOf(hubParams(hub)!) === hub && JSON.stringify(hubParams(hub)) === JSON.stringify(params)), `${hubs.length} hubs`);
  ok("an address that is not a hub is none", ["jobs", "wizard-jobs", "jobs-in-mars", "backend-developer", "backend-developer-jobs-in-remote"].every((hub) => hubParams(hub) === null));
  const counts = await hubCounts();
  const indexable = new Set(hubs.filter(({ params }) => (counts.get(hubCountKey(params)) ?? 0) >= HUB_MIN_JOBS).map(({ hub }) => hub));

  const bad: string[] = [];
  let withList = 0;
  let next = 0;
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      while (next < hubs.length) {
        const { hub, params } = hubs[next++];
        const page = await get(`/search/${hub}`);
        const count = counts.get(hubCountKey(params)) ?? 0;
        const indexed = /<meta name="robots" content="index, follow"/.test(page.body);
        const shown = count === 0 ? /No open roles|No .*jobs/.test(page.body) : page.body.includes(`${count.toLocaleString("en-IN")} open role`);
        const canonical = page.body.includes(`/search/${hub}"`);
        const list = /"@type":"ItemList"/.test(page.body);
        if (list) withList += 1;
        if (page.status !== 200 || !shown || !canonical || indexed !== indexable.has(hub)) bad.push(`${hub} ${page.status} count:${count} shown:${shown} canonical:${canonical} indexed:${indexed}`);
      }
    }),
  );
  ok("every hub renders signed out with its count, canonical address and index rule", bad.length === 0, bad.length ? bad.slice(0, 5).join("; ") : `${hubs.length} pages, ${indexable.size} indexed`);
  ok("hubs with public jobs carry ItemList data", withList >= indexable.size * 0.8, `${withList} of ${hubs.length}`);
  ok("an unknown hub is a 404", (await get("/search/wizard-jobs-in-mars")).status === 404);
  const variant = await get("/search/backend-developer-jobs-in-pune?exp=3-5");
  ok("a variant of a hub is not indexed and points to the hub", /noindex/.test(variant.body) && variant.body.includes('/search/backend-developer-jobs-in-pune"'));

  const sitemap = await get("/sitemap/0.xml");
  const listed = new Set([...sitemap.body.matchAll(/<loc>[^<]*\/search\/([a-z-]+)<\/loc>/g)].map((m) => m[1]));
  const missing = [...indexable].filter((hub) => !listed.has(hub));
  const extra = [...listed].filter((hub) => !indexable.has(hub));
  ok("the sitemap lists /search and exactly the indexed hubs", sitemap.status === 200 && /<loc>[^<]*\/search<\/loc>/.test(sitemap.body) && missing.length === 0 && extra.length === 0, `${listed.size} listed, missing ${missing.slice(0, 3).join(",")}, extra ${extra.slice(0, 3).join(",")}`);

  console.log(failed === 0 ? "PASS search-hubs-smoke" : `FAIL search-hubs-smoke (${failed})`);
}

main()
  .catch((error) => {
    console.error(error);
    failed += 1;
  })
  .finally(async () => {
    await db.$disconnect();
    process.exit(failed === 0 ? 0 : 1);
  });
