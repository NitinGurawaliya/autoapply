# Phase Q — Job search and Naukri per company

Design: [TDD.md](TDD.md). Index: [docs/TASKS.md](../TASKS.md).

<a id="q1"></a>
## [x] Q1 — The search page, drawn for the owner's OK
Do: `design/search.html`: phone 390 px and desktop 1080 px, light and dark, in the company pages' public look: the box,
filter chips with counts, result cards, paging, a landing page's title and intro; loading, no results, error.
Design: [TDD 5](TDD.md#5-ui).
Done when: the owner approves the board.
Done 11 Dec: approved on the third drawing (owner: "make it simple like" jobsinblr.in): a front page of counts (fields,
cities, companies, roles) and one list per search with a row of cities, a row of experience and cards. `design/search.html`.

<a id="q2"></a>
## [x] Q2 — Search index: tsvector, city keys, company trigrams
Do: migration `job_search` (`Job.search` and its trigger, `Job.cities`, GIN indexes, `pg_trgm` on `Employer.name`),
`modules/jobs/cities.ts cityKeys`, set in `storeJobs`, a batched backfill script; `scripts/cities-test.ts`.
Design: [TDD 4.1](TDD.md#41-data).
Done when: every open job has `search` set; 95 % or more of open India jobs have a city; `cities-test` prints PASS.
Done 11 Dec: migrations `job_search`, `job_department` (deploy); backfill 115,811 rows: all 103,443 open jobs have `search`,
76,228 of 78,254 open India jobs a city (97.4 %); cities-test PASS. `cities.ts`, `storeJobs` writes `cities` and
`department` by raw SQL (a worker on an older client still can), `scripts/search-backfill.ts`, `scripts/cities-test.ts`.

<a id="q3"></a>
## [x] Q3 — searchJobs with counts
Do: `modules/jobs/search.ts` (params, visible sources by viewer, relevance and newest, facets each leaving out its own
filter, per-facet timeout, cache), `lib/search-url.ts`; `scripts/search-test.ts`.
Design: [TDD 4.3](TDD.md#43-search-module-modulesjobssearchts), [4.2](TDD.md#42-who-sees-what-owner-decision-11-dec).
Done when: `search-test` prints PASS, and 50 production searches run at p95 under 300 ms.
Done 11 Dec: search-test PASS (30 checks); 50 production searches, database time p50 34 ms, p95 128 ms (was 556 ms with
one count statement: now an index-only read, migration `job_search_cover`, and four count statements side by side).
`modules/jobs/search.ts`, `lib/search-url.ts`, `scripts/search-test.ts`; ARCHITECTURE 6.29.

<a id="q4"></a>
## [x] Q4 — /search, signed out
Do: `app/search/page.tsx` and its parts as drawn in Q1, behind `SEARCH_PAGES`; loading, empty, error states.
Design: [TDD 5](TDD.md#5-ui).
Done when: the page matches the board at 390 and 1080 px, light and dark, checked in the browser.
Done 11 Dec: checked at 390 and 1280 px, light and dark: front page (78,108 jobs, 12,994 companies), lists by words, role,
field, city, company; no results, only-private (Infosys: 1,209 counted, none listed), the limit at the 31st typed search.
`app/search/*`, `searchOverview`, `role=` (`roleFamily`, migration `job_search_role`), `lib/search-pages-gate.ts`, proxy.

<a id="q5"></a>
## [x] Q5 — /search, signed in
Do: every page and filter, the match on the visible page and "Apply with agent"; Naukri listings for every signed-in
user; the per-account limit; the profile menu's link; All jobs (`/feed?mode=all`) points here.
Design: [TDD 4.4](TDD.md#44-signed-in).
Done when: a signed-in test user sees Naukri jobs with their match and applies from a result; signed out sees none.
Done 11 Dec: search-pages-smoke PASS (15 checks): signed out the Naukri fixture counted, not listed; signed in 17 of 20
real Python/Bengaluru results Naukri, 13 with a match (45-62), Apply from a card made an application (runner: blocked,
test profile). `searchFits`, `myApplicationsFor`, `SwipeApply`, menu link; checked at 390 px in the browser.

<a id="q6"></a>
## [x] Q6 — Landing pages and the sitemap
Do: `app/search/[hub]/page.tsx`, the role and city lists, `ItemList` JSON-LD, `noindex` under 5 jobs, `app/sitemap.ts`.
Design: [TDD 4.5](TDD.md#45-landing-pages).
Done when: every hub in the lists renders, the sitemap lists the indexable ones.
Done 11 Dec: search-hubs-smoke PASS: 312 hubs render (counts equal searchJobs'), 262 indexed (5+ jobs) and exactly
those in sitemap 0, ItemList on all 312, unknown hub 404. `lib/search-hubs.ts`, `app/search/[hub]`, `list.tsx`
(shared), `(index)` group, `hubCounts()` (3 s, hourly), `app/sitemap.ts`.

<a id="q7"></a>
## [x] Q7 — Naukri on company pages
Do: per TDD 4.2 (owner, 11 Dec): a company's Naukri jobs counted on its page for everyone and listed for signed-in
users only; `refreshEmployerCounts` and `employerPage` by viewer.
Design: [TDD 4.2](TDD.md#42-who-sees-what-owner-decision-11-dec).
Done when: Infosys's page shows its Naukri jobs to the users the decision names, and to no one else.
Done 11 Dec: search-pages-smoke PASS: Infosys (was a 404) counts 1,209 signed out, lists none, sign-in card, noindex;
signed in lists them (50 of the newest 200 on page 1). company-pages-smoke PASS (Naukri-only check moved to Q7's rule).
`employer-pages.ts` (`signedInCounts`, viewer), `private-sources.ts SIGNED_IN_LISTED`, `companies/[slug]/page.tsx`.
