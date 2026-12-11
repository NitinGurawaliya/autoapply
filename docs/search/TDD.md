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
3. Signed in: every filter and page, Naukri listings too, each result with the user's match where the app has worked
   it out, and "Apply with agent". Signed out: a preview (4.2).
4. Naukri per company: a company's Naukri jobs counted on its page, and listed for signed-in users (4.2).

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

### 4.2 Who sees what (owner decision, 11 Dec)
The page exists to show how big and how well read our database is (role family, level, skills, city and pay from the
model's reading of every job), without handing it to a scraper.
- **Signed out: a preview**, for Google and new visitors. `/search` and the landing pages (`/search/[hub]`) show the
  total count, the counts beside every filter and the top 20 results; no page 2 (a "Sign in to see all N" card ends the
  list), no open API. Naukri and Hirist listings are never shown on a public page, but the counts include them (the
  database's size is the point). A search whose results are all private shows the count and the sign-in card.
  A per-visitor limit: 30 typed searches an hour per address, hashed (`lib/rate-limit.ts`; a visitor id would not do:
  a client without cookies gets a new one on every request). Filter links are cached pages and not counted.
- **Signed in: the full search**, every filter and page (to 50), Naukri listings included for every signed-in user
  whether or not they connected Naukri (owner: "for all users its ok to show all naukri jobs", kept behind sign-in so
  the database cannot be read whole); the user's match where the app has worked it out; "Apply with agent". A
  per-account limit of 300 result pages a day.
- Company pages follow the same rule (Q7): signed out, the counts include Naukri jobs and the list does not; signed in,
  the list does too. As built: counted live per page (`signedInCounts`), not stored in `Employer.openJobs`, which stays
  the public count that the index, letters and sitemap use; so `refreshEmployerCounts` is unchanged and no worker
  restart is needed.
- Not chosen: Naukri listings on public pages (republishing Naukri's content where anyone can read it, ARCHITECTURE
  6.20), and Naukri only for users who connected it (hides most of the database from most users).

### 4.3 Search (module `modules/jobs/search.ts`)
`searchJobs(params, viewer)`, no user needed:
- `params`: `q`, `cities[]`, `exp` (0-1, 1-3, 3-5, 5-10, 10+), `field` (tracks), `employer`, `days`, `pay`, `remote`,
  `sort` (relevance, newest), `page` (20 a page).
- `viewer`: `null` (signed out) or the user's id. Listed sources: the public boards; every source for a signed-in
  viewer (4.2). Counts and facets always cover every source.
- Signed out: page 1 only, 20 results. Signed in: `page` up to 50.
- Order: relevance = `ts_rank_cd(search, query)` with a small boost for recency and for India; newest = `postedAt`.
  Without `q`, newest.
- Counts (facets): city, experience band, field and top 10 companies over the same filtered set, each leaving out its
  own filter (a city's count shows what picking it would give). One statement per facet, in parallel, capped at
  50 ms each by `statement_timeout`; a facet that times out is left out, never the results.
- Cache: the first page of a search without `q`, 5 minutes in memory (hubs and empty searches are most of the traffic).

### 4.4 Signed in
For the visible page only, the match (`modules/jobs/browse.ts searchFits`: the feed's score and fit for those 20 jobs,
verdicts from cache only, no model call), given 2 s and left off when slower (the swipe checks it anyway). Apply sends the
feed's right swipe (`/api/swipes`) from the card, which then links to the application; a job applied to shows its
status; a job that fails the person's rules shows the first reason instead of Apply (as the company pages); a board the
agent doesn't apply on says "Apply on the posting". A Naukri job, to someone who hasn't connected Naukri, says "Connect Naukri to apply" (to Account), as the company pages do. Without a profile, Apply goes to the resume step. Every job opens
`/jobs/[id]`. The profile menu has "Search jobs"; All jobs (when `ALL_JOBS` is on) opens `/search?sort=new`.

### 4.5 Landing pages
`/search/[hub]`: a role or a field and/or a city from fixed lists, rendered by the same list with the filters set, a
title and a one-line intro, `ItemList` JSON-LD, in the sitemap; a hub with fewer than 5 jobs is `noindex`. As built
(Q6): the lists are `lib/search-hubs.ts`, the 14 roles of the reading's role family and the 9 fields (we have no search
log yet to pick "the most searched" from; revisit once there is one) and the 12 cities with the most jobs, plus
`remote-jobs`: `backend-developer-jobs-in-pune`, `finance-jobs`, `jobs-in-kochi`, 312 in all. Every link the search
pages make to such a filter set uses the hub address (`searchPath`). A hub's count for its noindex and the sitemap comes
from `hubCounts()`, one grouped read an hour. The address adds only experience, a page and the order; those variants
point to the hub and are not indexed.

### 4.6 Security and abuse
Read-only, public columns only (`public.ts`'s set). `q` at most 80 characters, parameterised SQL. 20 a page; signed
out page 1 only, signed in at most page 50. No personal data. Limits (4.2): 30 searches an hour per visitor signed out,
300 result pages a day per account signed in, by `lib/rate-limit.ts`; over the limit the page says so (drawn in Q1).
Naukri listings reach only signed-in viewers, so the whole database is never one unauthenticated crawl away.

### 4.7 Failures and observability
A search that fails shows the error state with Try again; facets fail alone. Each search logs its time and result count
(no query text for signed-in users).

### 4.8 Code map
`prisma/migrations/*_job_search`, `modules/jobs/cities.ts`, `modules/jobs/search.ts`, `app/search/page.tsx`,
`app/search/[hub]/page.tsx`, `lib/search-url.ts`, `app/sitemap.ts`, `scripts/search-test.ts`, `scripts/cities-test.ts`.

## 5. UI
`design/search.html`, approved 11 Dec on its third drawing (owner: "make it simple like" jobsinblr.in). Two kinds of page,
in the company pages' public look (their top bar, tokens, pills for what is toggled):
- **`/search` with nothing chosen:** "Jobs in India", one line of numbers (open jobs, companies, new in 3 days), the
  box; "What do you work in?" as tiles of a field's name and count, "Browse all N jobs"; then plain lists with counts:
  cities, the companies with the most jobs, tech roles, fresher and remote. Every row opens its list.
- **A list (a search, a field, a city, a company, a landing page):** where you are, the title ("Python developer jobs
  in Bengaluru") and "N open roles", one row of cities and one of experience (no counts on them), then cards: logo,
  company, New or the match, the role, three tags (experience, work mode, city), two lines of the posting, skills and
  age, "View details" and "Apply with agent". The search icon in the top bar opens the box. Signed out: the first 20,
  then the sign-in card; signed in: a pager.
- States: loading (the layout in grey), no results (the same search across India with its count), every match a
  signed-in job (the count and the sign-in card), error with Try again, the limit.
The counts beside every filter that Q3 computes stay in `searchJobs` (the "nearest wider search" uses them); this page
does not show the other filters (company, days, pay, remote): their address parameters still work.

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
- A signed-in account used as a scraper: the per-account page limit (4.6) and page 50 as the last page.
- Facet counts on a broad search may be slow: capped per facet (4.3).
- City keys from free-text places: a job in an unknown place has no city and shows under none (counted in the check).

## 10. Decisions closed with the owner
- 11 Dec: who sees what (4.2): signed out a preview (counts, top 20, no paging, per-visitor limit, no Naukri listings
  but Naukri in the counts); signed in everything, Naukri for all signed-in users, per-account limit, match, Apply.
- Open: the hub lists; the look (Q1).

## 11. Sources
jobsinblr.in hub API (`/api/v1/jobs/hubs/jobs-in-<city>/jobs`, owner-permitted, 9 Dec); docs/feed/TDD.md 4.3-4.4;
docs/employers/TDD.md 4.2; ARCHITECTURE 6.20.
