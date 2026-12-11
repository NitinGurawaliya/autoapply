# Phase C — Company profiles, an A–Z directory, and fast public pages

Design: [TDD.md](TDD.md). Index: [docs/TASKS.md](../TASKS.md).

<a id="c1"></a>
## [x] C1 — The directory and the company page, drawn for the owner's OK
Do: `design/companies-v2.html`: the directory, a letter page and a company page, phone 390 px and desktop 1080 px,
light and dark, loading and empty states, in the public pages' look (`design/search.html`).
Design: [TDD 5](TDD.md#5-ui), [TDD 4.3-4.5](TDD.md#43-how-it-hires-employer-pagests-companystats).
Done when: the owner approves the board.
Done 11 Dec: third drawing approved ("Yes, build it") after two redraws (owner: "too much info", "make it smooth"): a
header with three numbers, Roles and About tabs, match rings, one sticky action, a hiring-now carousel, a command palette.

<a id="c2"></a>
## [x] C2 — Fast company pages
Do: `employer-pages.ts` (cached signed-out reads), `app/companies/[slug]/page.tsx` (the match streamed from cached
verdicts, never the model in the request), the letter page's HTML slimmed.
Design: [TDD 3.3](TDD.md#33-speed).
Done when: signed in, a company page renders with no model call; warm production first byte under 400 ms signed out.
Done 11 Dec: local warm first byte 0.23-0.31 s signed out (was 2-4 s; database across the world); signed in, the match is
cached verdicts only, the model after the response. `employer-pages.ts` (page and route kept 10 min), `[slug]/page.tsx`,
`scripts/company-speed-check.ts`. Production, warm, from India: median 397 ms (was 480-720 ms).

<a id="c3"></a>
## [x] C3 — Company facts
Do: `EmployerProfile` (migration), `modules/jobs/company-profile.ts`, `worker/handlers/company-profile.ts`,
`scripts/company-profile-test.ts`.
Design: [TDD 4.1](TDD.md#41-data), [TDD 4.2](TDD.md#42-company-facts-modulesjobscompany-profilets-worker-queue-company-profile).
Done when: the 943 employers with 20+ jobs have been read; the share with an industry or About is measured and pasted.
Done 12 Dec: 947 employers with 20+ jobs read; 542 (57%) have an industry or About, 389 matched on Wikidata (Infosys, TCS,
Wipro, Capgemini, Cognizant...), 532 with an About. Wikidata labels carry the legal ending ("Infosys limited"): names asked
with it. `company-profile.ts`, nightly queue `company-profile` (600 a night), `scripts/company-profile-run.ts --slug`.

<a id="c4"></a>
## [x] C4 — The A–Z directory
Do: `Employer.privateJobs` (migration, `refreshEmployerCounts`), `app/companies/(index)`, `app/companies/browse/[letter]`.
Design: [TDD 4.4](TDD.md#44-directory).
Done when: every hiring company is under its letter with its count; the index's box suggests companies.
Done 11 Dec: 12,929 hiring companies (10,363 with Naukri jobs, `privateJobs`) across the letters, I = 609 on 3 pages;
"ici" suggests 6 ICICI companies, "infosis" finds Infosys. `employer-pages.ts` (directory reads, hourly), `api/companies/suggest`,
`companies/company-palette.tsx`, `(index)/page.tsx`, `browse/[letter]/page.tsx`, `parts.tsx`; migration `20261211040000_company_profiles`.

<a id="c5"></a>
## [x] C5 — The company page, rebuilt
Do: `employer-pages.ts companyStats`, `app/companies/[slug]/page.tsx`, its parts.
Design: [TDD 4.3](TDD.md#43-how-it-hires-employer-pagests-companystats), the C1 board.
Done when: Infosys and Razorpay show facts, About, how they hire and where, as on the board, signed in and out.
Done 12 Dec: Infosys (Wikidata Q26989: IT service management, Bengaluru, 1981, 10,000+, NSE: INFY; 1,242 roles, +673 in 7 days,
3-6 years, 11 cities) and Razorpay (Payment system, 2014; 6 weeks of pace) as on the board, signed in (skills and years marked) and out.
`companyStats` (1 h, 0.5-2.3 s cold), `company-view.tsx`, `company-tabs.tsx`, `[slug]/page.tsx`, `loading.tsx`; DESIGN.md row.

<a id="c6"></a>
## [x] C6 — One flow across feed, search and companies
Do: the links in [TDD 4.5](TDD.md#45-product-flow).
Design: [TDD 4.5](TDD.md#45-product-flow).
Done when: from the feed, a person reaches search, a company and an application without typing an address.
Done 12 Dec: feed (profile menu; "Explore all jobs" and "Companies hiring" when caught up) -> search card's company name ->
company page (For you, Apply to the N that fit; cities into search) -> role -> job page (Apply; "More at <company>" with its
facts). `feed/page.tsx`, `search/parts.tsx`, `j/[slug]/share-sections.tsx`; company and search smokes PASS.
