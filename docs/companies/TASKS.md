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
## [ ] C2 — Fast company pages
Do: `employer-pages.ts` (cached signed-out reads), `app/companies/[slug]/page.tsx` (the match streamed from cached
verdicts, never the model in the request), the letter page's HTML slimmed.
Design: [TDD 3.3](TDD.md#33-speed).
Done when: signed in, a company page renders with no model call; warm production first byte under 400 ms signed out.

<a id="c3"></a>
## [ ] C3 — Company facts
Do: `EmployerProfile` (migration), `modules/jobs/company-facts.ts`, `worker/handlers/company-facts.ts`,
`scripts/company-facts-test.ts`.
Design: [TDD 4.1](TDD.md#41-data), [TDD 4.2](TDD.md#42-company-facts-modulesjobscompany-factsts-worker-queue-company-facts).
Done when: the 943 employers with 20+ jobs have been read; the share with an industry or About is measured and pasted.

<a id="c4"></a>
## [ ] C4 — The A–Z directory
Do: `Employer.privateJobs` (migration, `refreshEmployerCounts`), `app/companies/(index)`, `app/companies/browse/[letter]`.
Design: [TDD 4.4](TDD.md#44-directory).
Done when: every hiring company is under its letter with its count; the index's box suggests companies.

<a id="c5"></a>
## [ ] C5 — The company page, rebuilt
Do: `employer-pages.ts companyStats`, `app/companies/[slug]/page.tsx`, its parts.
Design: [TDD 4.3](TDD.md#43-how-it-hires-employer-pagests-companystats), the C1 board.
Done when: Infosys and Razorpay show facts, About, how they hire and where, as on the board, signed in and out.

<a id="c6"></a>
## [ ] C6 — One flow across feed, search and companies
Do: the links in [TDD 4.5](TDD.md#45-product-flow).
Design: [TDD 4.5](TDD.md#45-product-flow).
Done when: from the feed, a person reaches search, a company and an application without typing an address.
