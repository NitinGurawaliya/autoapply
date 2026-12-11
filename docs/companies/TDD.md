# Phase C — Company profiles, an A–Z directory, and fast public pages (owner, 11 Dec)

Tasks: [TASKS.md](TASKS.md). Builds on Phase W (`docs/employers/TDD.md`, the employer and its pages) and Phase Q
(`docs/search/TDD.md`, search and Naukri on company pages). Reference the owner named: myjobb.ai/company and its company
pages (content and flow only, never its look).

## 1. Goals and non-goals
Goals:
- `/companies` as one directory: a company search box with suggestions, letter jumps, every hiring company A to Z with
  its count, one page per letter so each stays fast.
- A company page that tells you about the company, not only its jobs: what it does, facts (industry, HQ, founded, size,
  listed), how it hires (from our own postings), where it hires (with links into search), then its jobs.
- One product flow: someone who doesn't want the feed explores search and company pages and applies from either;
  every page links to the next useful one.
- Fast: a signed-out company or directory page answers from cache; a signed-in one never waits on the model.

Non-goals: ratings, reviews, perks, salaries reported by employees, funding (other sites' content: AmbitionBox,
Glassdoor, Crunchbase; owner chose own and open data, 11 Dec). Editing company facts by hand in the UI.

## 2. Facts the design rests on (measured 11 Dec)
- 12,930 employers are hiring: 2,701 with public-board jobs, 10,229 with Naukri jobs only; 943 have 20 jobs or more.
  12,758 have a logo; only 2,087 have a known website (Naukri names none).
- The busiest letters: S 1,443, A 1,383, C 816 companies. One page for all would be ~13,000 rows.
- Production (Vercel, warm, from India): `/companies` 0.72 s to first byte, a letter page 0.67 s and 635 KB of HTML,
  a company page 0.48-0.61 s and 110-224 KB. Cold: 2.6 s.
- Signed in, a company page waits on `employerFits` (feed match plus the model on the closest 30): 42 s on a first
  view and 14 s on a second for Accenture, measured from here (database round trip ~310 ms). Search already shows the
  match from cached verdicts only, within a 2 s budget (Q5).
- What we hold about a company today: name, slug, domain (2,087), logo, stage (startup/midsize/mnc), counts. Job raw
  data has no company facts (Naukri: none; Greenhouse, Ashby, Lever, Workday, SmartRecruiters: none).
- Wikidata answers by official website (P856): infosys.com gave founded 1981, 200,364 employees, HQ Bengaluru,
  industry, ticker INFY. Its data is CC0 (free to reuse). Its public SPARQL endpoint asks for a descriptive User-Agent
  and modest rates.
- Our postings already give, per employer: cities, departments, skills and experience (the reading), posted pay where
  the board gives it, posting dates.

## 3. Options and decision
### 3.1 Company facts
- **Own and open data (chosen, owner 11 Dec):** Wikidata by website, else by name with evidence; the company's own
  website for an About line; our own postings for how it hires.
- Postings only: thin for the 10,229 Naukri-only companies. Third-party review sites: not ours to republish.

### 3.2 Directory
- **All hiring companies, one page per letter (chosen, owner 11 Dec)**, the index page showing the search box, the
  letters and the companies with the most jobs. Naukri-only companies are listed with their count (Q7: counts are for
  everyone); their pages are not indexed.
- One page for every company: ~13,000 rows, slow on a phone.

### 3.3 Speed
- Signed out: cache each page's data (`unstable_cache`, keyed by slug and filters, 10 minutes, tagged by employer) and
  keep the HTML small (the letter page sends names and counts only).
- Signed in: render the jobs at once; the match streams in from cached verdicts only (as search and the job page do),
  and the model's judgements for the rest are queued for the worker, not run in the request.

## 4. Architecture
### 4.1 Data
New table `EmployerProfile` (one row per employer, written only by `modules/jobs/company-profile.ts`):
`employerId` (key), `about` (one or two sentences, ours), `industry`, `hq`, `founded` (year), `size` (an employee
band: 1-10, 11-50, 51-200, 201-1K, 1K-5K, 5K-10K, 10K+), `listed` (ticker and exchange), `website`, `wikidataId`,
`sources` (Json: which field came from where), `checkedAt`. Nothing user-related.

`Employer.privateJobs` (Naukri's open jobs, kept by `refreshEmployerCounts`) so the directory can list and count
Naukri-only companies without a live count per row; the company page keeps Q7's live count.

### 4.2 Company facts (`modules/jobs/company-profile.ts`, worker queue `company-profile`)
1. Wikidata: by website when the employer has a domain; else by name, accepted only when the entity is a company
   (P31 business/enterprise) with India in its countries or HQ, and the name matches after `nameKey` folding. One
   SPARQL call per 50 employers; a descriptive User-Agent; at most 1 request a second.
2. The company's website (domain known): its home page's `<meta name="description">` and `og:description`, one GET with
   a 5 s timeout, robots.txt honoured. The model writes `about` from that and the Wikidata description (`lib/llm.ts`,
   Zod, cached by employer), never from a Naukri posting.
3. Order: the 943 employers with 20+ jobs first, then by jobs. Refreshed every 60 days; a miss is retried after 30.
Never: logging page text, storing a page.

### 4.3 How it hires (`employer-pages.ts companyStats`)
From open jobs and the last 6 months of postings, every listed source: roles posted per month, top cities (each linking
to a search landing page, `searchPath`), top skills, the usual experience band, the pay range where postings give one,
departments. Counts and aggregates only: no posting text from Naukri appears signed out.

### 4.4 Directory
`/companies`: the box (suggestions from `suggestEmployers`), letters A-Z and #, then the 60 companies with the most
jobs. `/companies/browse/[letter]`: every hiring company under the letter, name and count, no logos or places (the HTML
stays small), 300 to a page. Both read `openJobs + privateJobs`.

### 4.5 Product flow
- Feed: "Explore all jobs" (search) and "Companies hiring" links in the profile menu and on the feed's empty state.
- Search card: the company name opens its company page.
- Job page: "More at <company>" (exists, X6) and the company's facts line.
- Company page: "Apply with agent" on each job, "Apply to all that fit" (X5), and city links into search.

### 4.6 Failures and observability
A failed facts read leaves the old row; the page shows what it has and hides the rest. Counts of filled fields are
logged per run (no text).

### 4.7 Code map
`modules/jobs/company-profile.ts` (new), `worker/handlers/company-profile.ts` (new), `modules/jobs/employer-pages.ts`
(stats, directory, cache), `modules/jobs/employers.ts` (`privateJobs`), `app/companies/*`, `app/search/parts.tsx`.

## 5. UI
Drawn in `design/companies-v2.html` for the owner's OK (C1) before any page is rebuilt: the directory (box, letters,
top companies), a letter page, and a company page (header with facts line, About, Facts, How they hire, Where they
hire, jobs, sign-in card), phone 390 and desktop 1080, light and dark, loading and empty states.

## 6. Testing
`scripts/company-profile-test.ts` (Wikidata match rules on fixtures), `scripts/company-pages-smoke.ts` extended, and a
timing check: warm production first byte under 400 ms for a company page signed out, and a signed-in page that renders
without a model call.

## 7. Rollout
C2 (speed) first: it helps the pages as they are. C1's board, then C3-C6 behind `COMPANY_PAGES` as today.

## 8. Risks
- A wrong Wikidata match: name matches need India evidence, and a match can be cleared by the owner (`sources.owner`).
- The model writing claims: `about` is built only from the company's own description and Wikidata's.

## 9. Decisions closed with the owner
- 11 Dec: company facts from our postings, the company's own website and Wikidata; no ratings, perks or funding.
- 11 Dec: every hiring company in the directory, one page per letter; Naukri-only companies listed with their counts.

## 10. Sources
myjobb.ai/company and myjobb.ai/company/3m (read 11 Dec, for content and flow). Wikidata SPARQL endpoint
(query.wikidata.org), CC0.
