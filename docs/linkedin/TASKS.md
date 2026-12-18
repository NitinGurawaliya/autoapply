# LinkedIn — tasks

Design: [TDD.md](TDD.md). Index lines in [docs/TASKS.md](../TASKS.md).

<a id="l1"></a>
### L1 — LinkedIn connect: the person signs in on LinkedIn's page in our window [x]
Do: `modules/sources/sites.ts`, `apply/sites/linkedin.ts`, `apply/sites/drivers.ts`, `apply/sites/lean.ts`, `scripts/linkedin-connect.ts`.
Design: [TDD 3](TDD.md#3-options-and-decision), [4.1](TDD.md#41-connect-l1).
Done when: `scripts/linkedin-connect.ts --email <user>` on a computer with a screen ends `outcome: connected` after the person signs in, and `LinkedinDirect.open` reads that user's job record (200).
Done 19 Dec: connected through IPRoyal (after its identity check), 5.0 MB lean; from the window: job 200, search 200 (221 jobs), questions 200 (6), form 200 (8 keys, all read), 129 KB proxy, 8 s. Node's own client was refused (404/429) and ended a session, so `linkedinDirect.ts` sends every call by the window's fetch (`apply-site`).

<a id="l2"></a>
### L2 — LinkedIn Easy Apply by its own requests, the mock and the smoke [x]
Do: `apply/sites/linkedinDirect.ts`, `apply/runner.ts runLinkedinDirect`, `apply/sites/naukriDirect.ts call`, `lib/site-flags.ts`, `jobs/boards.ts`, `apply/urls.ts`, `config/rules.json`, `app/mock/linkedin/mock.ts`, `scripts/linkedin-direct-smoke.ts`.
Design: [TDD 2](TDD.md#2-facts-the-design-rests-on-18-dec-nitins-account-the-browser-pane), [4.3](TDD.md#43-apply-l2-runnerts-runlinkedindirect-appsiteslinkedindirectts), [4.5](TDD.md#45-security-and-rules).
Done when: `npx tsx scripts/linkedin-direct-smoke.ts` prints PASS.
Done 18 Dec: smoke 15/15 PASS (23 mock requests); protocol proven by one real direct submit from the browser (Ultrabot 4502098808, applied 11:09:44Z). New: linkedinDirect.ts, runLinkedinDirect, mock, smoke; packed replies in `call`.

<a id="l3"></a>
### L3 — LinkedIn jobs from the user's Easy Apply searches [x] dropped
Do: `jobs/fetchers/linkedinJobs.ts`, `scripts/import-linkedin-search.ts`.
Design: [TDD 4.4](TDD.md#44-jobs-l3).
Done when: a dry run for a connected user lists Easy Apply jobs on their tracks with descriptions, and `--write` stores them as `source = "linkedin"`.
Dropped 19 Dec (owner: "go with linkedin public search"): jobs come from the shared reader on LinkedIn's public search (L7), so a user's account only applies. The dry run worked (28 jobs for Nitin, 1.4 MB); the script stays for a one-off import.

<a id="l4"></a>
### L4 — One real LinkedIn apply through the runner [x]
Do: no code; a swipe on a stored LinkedIn job with `ENABLE_LINKEDIN=1 ENABLE_LINKEDIN_APPLY=1` on a worker with a screen.
Design: [TDD 4.3](TDD.md#43-apply-l2-runnerts-runlinkedindirect-appsiteslinkedindirectts), [6](TDD.md#6-risks).
Done when: the application ends `submitted` with LinkedIn's "Applied" as the evidence, and LinkedIn's own record of the job says applied. Needs the owner's go.
Done 19 Dec (owner's go: "do it locally ... swipe a job from backend"): Astra Security "AI Engineer" (4502356603) for Nitin, `swipeRight` then `runApplication` in one local process (flags on there only), submitted in 6.3 s, 134 KB proxy, 3 questions all from his own answers; LinkedIn's record: applied 18:41:09Z. The job was then closed in our DB, since live main does not yet treat `linkedin` as private.

<a id="l5"></a>
### L5 — In-app LinkedIn connect (streamed, no code) [~]
Do: `sources/sites.ts` (`codeLogin`), `sources/connection.ts` (view), `apply/sites/drivers.ts` (`loginId: "none"`), `apply/sites/connect.ts` (no OTP screens, push copy), `app/(app)/account/connected-sites.tsx`, `app/(app)/account/sign-in-stream.tsx` (copy).
Design: [TDD 10.2](TDD.md#102-phone-sign-in-l5).
Done when: a user connects LinkedIn from Account on a phone and the connection ends `connected`.

<a id="l6"></a>
### L6 — The app's /mock/linkedin routes for test profiles [ ]
Do: route handlers under `app/mock/linkedin` serving `app/mock/linkedin/mock.ts`.
Design: [TDD 5](TDD.md#5-testing).
Done when: a test profile's swipe on a mock LinkedIn job ends `submitted` in the app.

<a id="l7"></a>
### L7 — LinkedIn jobs from its public search, by the shared reader [~]
Do: `jobs/fetchers/linkedinGuest.ts` (URL, cards, job page, planner), `jobs/fetchers/siteSearches.ts`, `apply/sites/linkedin.ts readPublicPage`, `apply/sites/drivers.ts` (reader), `config/rules.json shared_readers.linkedin`, `scripts/linkedin-reader-check.ts`.
Design: [TDD 10.1](TDD.md#101-jobs-the-public-search-l7).
Done when: `scripts/linkedin-reader-check.ts` passes (cards and a job page through the reader's own address), and once landed a reader run with `LINKEDIN_READER=1` stores open Easy Apply jobs with descriptions as `source = "linkedin"`.

<a id="l8"></a>
### L8 — LinkedIn in the feed: mark and messages [~]
Do: `lib/explain.ts` (daily limit, a site-neutral "already applied"), `public/boards/linkedin.png` + `components/ui/marks.tsx` (needs the owner's OK to download LinkedIn's icon).
Design: [TDD 10.3](TDD.md#103-feed-and-fresh-jobs-l8).
Done when: a connected user's feed shows LinkedIn jobs with LinkedIn's mark, and a refused swipe says why in LinkedIn's words.

<a id="l9"></a>
### L9 — LinkedIn live [ ]
Do: land on main; `npm run deploy`; on the screen worker `ENABLE_LINKEDIN=1 ENABLE_LINKEDIN_APPLY=1 LINKEDIN_READER=1`; on the web `ENABLE_LINKEDIN=1`.
Design: [TDD 10.4](TDD.md#104-going-live-l9).
Done when: a phone user connects LinkedIn from Account, sees LinkedIn jobs in the feed within the reader's next run, and a right swipe ends `submitted` with LinkedIn's "Applied".
