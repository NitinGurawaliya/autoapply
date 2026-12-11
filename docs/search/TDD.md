# Phase Q — Job search over our whole database, and Naukri per company

Owner, 11 Dec: "plan if we can start saving naukri jobs too per company and we can build a page just like job in blr is
for myjobb, a very proper search on their db so we can show our db more properly". Tasks: [TASKS.md](TASKS.md).

## 1. Goals and non-goals

Goals
1. A search page anyone can open, signed in or not, over every open job we hold in India: type a role, skill or company,
   narrow by city, experience, field, company, posted date, pay stated and remote, see counts beside each filter, page
   through results, open a job's page. Fast: under 300 ms for a search on production data.
2. Landing pages a search engine can index, one per common search ("Python developer jobs in Bengaluru",
   "Jobs in Pune"), the way jobsinblr's city hubs bring it visitors.
3. Signed in: each result shows the user's match where the app has worked it out, and "Apply with agent".
4. Naukri per company: a company's Naukri jobs counted and listed with its other jobs (needs the decision in 4.2).

Non-goals: a new job source; changing the feed, the daily set or matching; LinkedIn; an external search service.

## 2. Facts the design rests on (measured 11 Dec)

- Open India jobs: about 79,000 (Naukri 39,807, of them 34,183 from jobsinblr; Workday 16,548; Keka 4,971; SmartRecruiters
  4,777; Zoho Recruit 3,655; Greenhouse 3,549; Workable 1,954; Lever 1,251; Ashby 546; Hirist 166).
- Every job has an embedding except 812 Workday ones; 67,563 of the feed's 67,973 pool jobs have a model reading
  (role family, seniority, skills).
- Naukri companies: 10,337 `Company` rows, every one linked to an `Employer` (8,412 by a name another board shares);
  10,284 have open jobs. Top: Infosys 1,119, Capgemini 759, Credicus 510, EYGBS 379, Bajaj Finance 371.
- What exists (Phase X, W; docs/feed/TDD.md 4.3-4.4, docs/employers/TDD.md 4.2):
  - All jobs: signed in only, behind `ALL_JOBS=1` (`/feed?mode=all`, `lib/browse-url.ts`, `modules/jobs/browse.ts`):
    text, experience, field, place, company stage, days, pay stated, sort, 25 a page. No city, no company name, no counts.
  - Public company pages (`/companies`, `/companies/[slug]`, behind `COMPANY_PAGES`) and the public job page
    (`/j/[slug]`, `JobPosting` JSON-LD), sitemaps of employers and jobs.
  - Naukri and Hirist are kept off every public page (`modules/jobs/private-sources.ts PRIVATE_SOURCES`): company
    pages, their counts (`refreshEmployerCounts`), city lines and the sitemap. An employer with only Naukri jobs shows 0.
  - `feedRows` (match.ts) does the filtering but is per user (their boards, swipes, vector).
  - Text search today: `lower(title) LIKE '%q%'` or `Job.terms @> words` (GIN on `terms`). No tsvector, no pg_trgm.
- jobsinblr: city hubs (`/hubs/jobs-in-<city>`) of about two weeks of postings, with facets, 100 a page; a job page each.

## 3. Options and decision

### 3.1 Search engine
- A. Keep `LIKE` + `terms`: no ranking by relevance, a typo finds nothing, no counts.
- B. Postgres full-text search (a weighted `tsvector` on the job, GIN) plus `pg_trgm` for company names and typos.
- C. A search service (Typesense, Meilisearch, Algolia): better typo handling, a second store to keep in step, and a
  library outside the stack (CLAUDE.md).
- **Decision: B.** One store, no new service; Neon supports both extensions; 79k rows is small for Postgres.

### 3.2 Where the page lives
`/jobs/[id]` is taken (the signed-in job page). **`/search`** for the page and **`/search/[hub]`** for landing pages
(`python-developer-jobs-in-bengaluru`, `jobs-in-pune`, `react-developer-jobs`). All jobs (`/feed?mode=all`) stays for
the signed-in feed until Q5 makes `/search` its replacement.

## 4. Architecture

### 4.1 Data
- `Job.search tsvector`, kept by the same kind of trigger as `terms` (migration `job_search`): title weight A, the
  model's skills B, the description's first 2,000 characters D, `'simple'` configuration (role words, not English
  stems: "react" must not match "reaction"). GIN index. Backfill in batches of 5,000.
- `Job.cities text[]`: the city keys a job is in (`bengaluru`, `pune`, `delhi-ncr`, ...), from `location` and
  `offices` by one function (`modules/jobs/cities.ts cityKeys`, spellings mapped: Bangalore = Bengaluru, Gurgaon =
  Gurugram counted in delhi-ncr). Set at store (`storeJobs`) and backfilled. GIN index.
- `pg_trgm` index on `Employer.name` for the company box.

### 4.2 Naukri on public pages (owner decision, open)
- Option 1, signed-in only (as now, widened): `/search` shows Naukri jobs only to a signed-in user who connected Naukri,
  as the feed does; company pages count and list them for that user only. Public pages stay ATS-only.
- Option 2, public: drop Naukri from `PRIVATE_SOURCES` for listing (title, company, place, experience, posted, a link to
  our `/j/[slug]`), as jobsinblr shows them. More pages to index and fuller company pages; the listings are Naukri's
  content republished, and a public page that does so is more exposure than a signed-out read (ARCHITECTURE 6.20 keeps
  Naukri to job listings read for users).
- Recommendation: Option 1 now; Option 2 only on the owner's explicit decision.

### 4.3 Search (module `modules/jobs/search.ts`)
`searchJobs(params, viewer)`, no user needed:
- `params`: `q`, `cities[]`, `exp` (0-1, 1-3, 3-5, 5-10, 10+), `field` (tracks), `employer`, `days`, `pay`, `remote`,
  `sort` (relevance, newest), `page` (20 a page).
- Visible sources: the public boards; Naukri too when `viewer` connected it (4.2 option 1).
- Order: relevance = `ts_rank_cd(search, query)` with a small boost for recency and for India; newest = `postedAt`.
  Without `q`, newest.
- Counts (facets): city, experience band, field and top 10 companies over the same filtered set, each leaving out its
  own filter (a city's count shows what picking it would give). One statement per facet, in parallel, capped at
  50 ms each by `statement_timeout`; a facet that times out is left out, never the results.
- Cache: the first page of a search without `q`, 5 minutes in memory (hubs and empty searches are most of the traffic).

### 4.4 Signed in
For the visible page only, the match where the app has it (`FitJudgement`, the feed's score), as the company page does
(`employerFits`); "Apply with agent" is the share page's Apply.

### 4.5 Landing pages
`/search/[hub]`: a role phrase and/or a city from fixed lists (the 40 most searched roles from our own searches and the
12 cities), rendered by the same page with the filters set, a title and a one-line intro, `ItemList` JSON-LD, in the
sitemap; a hub with fewer than 5 jobs is `noindex`.

### 4.6 Security and abuse
Read-only, public columns only (`public.ts`'s set). `q` at most 80 characters, parameterised SQL. 20 a page, at most
page 50. No personal data. Vercel's own limits; a per-IP limit only if traffic shows a need.

### 4.7 Failures and observability
A search that fails shows the error state with Try again; facets fail alone. Each search logs its time and result count
(no query text for signed-in users).

### 4.8 Code map
`prisma/migrations/*_job_search`, `modules/jobs/cities.ts`, `modules/jobs/search.ts`, `app/search/page.tsx`,
`app/search/[hub]/page.tsx`, `lib/search-url.ts`, `app/sitemap.ts`, `scripts/search-test.ts`, `scripts/cities-test.ts`.

## 5. UI
Not drawn yet: Q1 draws `design/search.html` (phone 390 px and desktop 1080 px, light and dark) in the company pages'
public look (their header, cards, chips, pills), for the owner's OK before any UI code (CLAUDE.md: the design is the spec).
States: loading, no results (with the nearest wider search), error.

## 6. API
None new: server components call `searchJobs` directly, as the company pages do.

## 7. Testing
`scripts/cities-test.ts` (spellings to keys), `scripts/search-test.ts` (filters, facets leaving out their own filter,
Naukri visibility by viewer, paging, a typo in a company name), and a latency check on production data (p95 < 300 ms
over 50 searches).

## 8. Rollout
Behind `SEARCH_PAGES` (off in production until the owner turns it on), like `COMPANY_PAGES`. The migration and backfill
first (no reader yet), then the page, then hubs and the sitemap.

## 9. Risks
- Naukri content on public pages (4.2).
- Facet counts on a broad search may be slow: capped per facet (4.3).
- City keys from free-text places: a job in an unknown place has no city and shows under none (counted in the check).

## 10. Decisions closed with the owner
- Open: 4.2 (Naukri public or signed-in only); the hub lists; the look (Q1).

## 11. Sources
jobsinblr.in hub API (`/api/v1/jobs/hubs/jobs-in-<city>/jobs`, owner-permitted, 9 Dec); docs/feed/TDD.md 4.3-4.4;
docs/employers/TDD.md 4.2; ARCHITECTURE 6.20.
