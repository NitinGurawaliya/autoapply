# LinkedIn Easy Apply — TDD (18 Dec 2026)

Owner, 18 Dec: "build the adapter for it ... just like Naukri ... make the request going via that and build adapter that I can sign in from Chromium, save the auth token". Tasks: [TASKS.md](TASKS.md). The protocol was read and proven on a real account that day (Nitin's, with his go).

## 1. Goals and non-goals

- Goal: a right swipe on a LinkedIn Easy Apply job sends the application through the user's own LinkedIn account, by LinkedIn's own requests, sent by the fetch of the user's signed-in Chrome window (18 Dec: LinkedIn refuses Node's own client from a residential address and ended a session whose cookies Node sent), so on a worker with a screen.
- Goal: the user signs in once on LinkedIn's own page in our Chrome window; the session is sealed and reused.
- Goal: LinkedIn jobs for the feed from the user's own Easy Apply searches.
- Non-goals: LinkedIn jobs that leave for a company site (73% of the jobs Foundit links to LinkedIn; those on a board we apply on are already routed, ARCHITECTURE 6.20); reading other people's profiles or messages; a shared signed-out reader (signed-out pages answered 429 from the laptop, 15 Dec); a window path for the apply; a phone-code connect (LinkedIn has none).

## 2. Facts the design rests on (18 Dec, Nitin's account, the browser pane)

1. Three applications sent that day: Ascendion 4503436779 and RecruitBots AI 4501894921 by LinkedIn's page, Ultrabot Innovations 4502098808 by our own request built from the reads below (LinkedIn's record: applied 11:09:44Z, reply `errors: []`, `jdpApplyState_<id>` "Applied").
2. The job record, `GET /voyager/api/jobs/jobPostings/<id>?decorationId=...WebFullJobPosting-65` (17 kB): `applyMethod` `...ComplexOnsiteApply` / `SimpleOnsiteApply` = Easy Apply, `...OffsiteApply` with `companyApplyUrl`; `jobState` LISTED; `applyingInfo.applied/appliedAt/closed`; `jobApplicationLimitReached`; `title`, `description.text`, `formattedLocation`, `listedAt`, `workRemoteAllowed`, `companyDetails.*.companyResolutionResult.name`.
3. The form record, `GET /voyager/api/voyagerJobsDashOnsiteApplyApplication?...OnsiteApplyApplication-67&jobPostingUrn=...&q=jobPosting` (139 kB): FormElements with urn `(<jobId>,<questionId>,<kind>)`, title, required, component (`singleLineTextFormComponent` with integer validation for years, `radioButtonFormComponent`, `textEntityListFormComponent` for dropdowns), options; LinkedIn's own prefill from the member's earlier answers; the member's saved resumes.
4. The Easy Apply screen, `POST /flagship-web/rsc-action/actions/navigation?screenId=...EasyApply` (539 kB streamed, small JSON body with the job id and a random tracking id): holds the submit request's template (the one object with `"requestId":"com.linkedin.sdui.requests.jobseeker.easyapply.submit"`) and every answer key's starting value. Keys: `ea.q::<questionId>::EMAIL::email`, `::PHONE_MOBILE::phoneCountryCode|phoneNumber`, `::LARGER_RESUME::selectedResume`, `::UNKNOWN::value_<a>_<b>` for the job's own questions; the follow box is `auto-binding-<uuid>` (ticked by LinkedIn).
5. The submit, `POST /flagship-web/rsc-action/actions/server-request?sduiid=...easyapply.submit` (about 6-8 kB): `{requestId, serverRequest: template, states, requestedArguments: {...template.requestedArguments, screenId, states, knownTemplateIds: []}}`, each state `{key, namespace: "MemoryNamespace", value, originalProtoCase, protoKey}`. Our own body, built from 4, applied (fact 1).
6. LinkedIn's older JSON submit (`voyagerJobsDashOnsiteApplyApplication?action=submitApplication`) answers 400 to every body tried: dead on the new web.
7. Search, `GET /voyager/api/voyagerJobsDashJobCards?...JobSearchCardsCollection-220&q=jobSearch&query=(...applyWithLinkedin:List(true),timePostedRange:List(r604800),experience:List(2)...)`: 237 Easy Apply "python ai engineer" jobs in India in one week at one level; 99+ for "python developer".
8. Of 60 of Foundit's LinkedIn links: 27% Easy Apply, 73% offsite (12 of 44 on our boards), 30% closed.
9. Every call needs the session cookies (`li_at`, `JSESSIONID`) and `csrf-token` = JSESSIONID's value; voyager calls add `x-restli-protocol-version: 2.0.0`.

## 3. Options and decision

- A. Drive LinkedIn's page in our Chrome (as Naukri's window path). Heavy (the page is MBs), slow, and LinkedIn's page sends sensor calls.
- B. LinkedIn's own requests from the worker, with the sealed session through the user's proxy (as Foundit). Four calls, about 0.7 MB unpacked per apply, far less packed.
- Decision: B (owner, 18 Dec: "make the request going via that"). No window fallback: anything not read ends the run unsent with its reason.
- Connect: LinkedIn has no phone-code login, so the OTP connect of Naukri, Hirist and Foundit cannot apply. The person signs in themselves on LinkedIn's own login page in our Chrome window (owner, 18 Dec: "I can sign in from Chromium"); the agent types nothing and never sees a password.

## 4. Architecture

### 4.1 Connect (L1)
`apply/sites/linkedin.ts`: `waitForSignIn` watches the window until the `li_at` cookie is set and the page is off `/login`, `/checkpoint/`, `/uas/`, `/authwall`, then confirms with LinkedIn's own `GET /voyager/api/me` from the page (200, first name). `connect.ts runConnect` unchanged (unstreamed window); the sealed state is `browser-state/<user>/linkedin.json`, `linkedin.com` cookies only. Light mode keeps `static.licdn.com` (LinkedIn's scripts) and drops its picture hosts (`lean.ts`). A streamed connect sends no code (`sendCode` refuses): the in-app connect is L5.

### 4.2 Data model
No migration. `Job.source = "linkedin"`, `externalId` = LinkedIn's job id, `applyUrl` = `/jobs/view/<id>/`; `SiteConnection.site = "linkedin"`; board `linkedin` (perUser, inactive company rows); caps in `signed_in_sources.linkedin` (15 applies a day, 4 minutes apart, 48 h pause after a check).

### 4.3 Apply (L2), `runner.ts runLinkedinDirect`, `apply/sites/linkedinDirect.ts`
1. Read the job: applied (ours if an earlier submit_attempt, else blocked `already_applied_on_site`), closed, offsite, limit reached: end unsent.
2. Read the questions and the screen; any component not read (checkbox, date, typeahead, list keys) or a question without exactly one key ends the run unsent.
3. Contact details and resume are the user's own LinkedIn account's (LinkedIn's fill, its chosen resume; the phone from the profile when empty). No LinkedIn resume: fail, nothing sent.
4. Every other question through `resolveForm` (guess and send; never-guessed keys asked once, `needs_input`). LinkedIn's saved answers are never sent unsourced: an optional question nothing answers goes empty.
5. `check('submit')`, the submit_attempt event, one submit; "Follow <company>" always unticked. Sent = no errors and the job "Applied". The submit is never sent twice: a lost or unread answer re-reads the job (applied → submitted, else `pending_verification`).
6. Queue: `apply-site`, as every signed-in site: the calls need the user's window, so a worker with a screen and LinkedIn apply on.

### 4.4 Jobs (L3)
`scripts/import-linkedin-search.ts`: the user's track searches (up to 4), Easy Apply only, India, newest first, the user's levels, pausing 8 s between pages; each kept job's own record read for its description (`jobs/fetchers/linkedinJobs.ts linkedinListing`), stored with `storeSiteListings("linkedin")`. By hand for now, like Foundit's.

### 4.5 Security and rules
Session sealed (`BROWSER_STATE_KEY`); every request through the user's own residential proxy (`egressFor(user, "linkedin")`); never a worker's address. IPRoyal answers 403 for linkedin.com (18 Dec, every session; Naukri fine), so LinkedIn uses its own provider, `LINKEDIN_PROXY_URL` (same `{session}` format; owner, 18 Dec: "use another proxy"). Nothing of the login pages stored, logged or screenshotted. Cookies, tokens and the phone never logged. A 401 is `needs_signin`; 403, 429 and 999 (LinkedIn's automation block) pause LinkedIn for the user. Hard rules unchanged: submit only after a right swipe, `isTest === false`, `check('submit')`.

### 4.6 Code map
`modules/sources/sites.ts` (site), `apply/sites/linkedin.ts`, `apply/sites/linkedinDirect.ts`, `apply/sites/drivers.ts`, `apply/runner.ts runLinkedinDirect`, `apply/sites/lean.ts`, `apply/sites/naukriDirect.ts call` (packed replies), `lib/queue.ts`, `lib/site-flags.ts`, `worker/index.ts directOn`, `jobs/boards.ts`, `jobs/fetchers/linkedinJobs.ts`, `app/mock/linkedin/mock.ts`, `scripts/linkedin-connect.ts`, `scripts/linkedin-direct-smoke.ts`, `scripts/import-linkedin-search.ts`, `config/rules.json`.

### 4.7 Env
`ENABLE_LINKEDIN=1` (feed, connect offered) and `ENABLE_LINKEDIN_APPLY=1` (applies); `LINKEDIN_PROXY_URL` (optional: a provider of its own for LinkedIn, `{session}` format; else `SIGNED_IN_PROXY_URL`, IPRoyal, which carries linkedin.com since the account's identity was verified, 18 Dec). Both off until L4 passes.

## 5. Testing
`scripts/linkedin-direct-smoke.ts` (the real runner on the mock: sent, asked, blocked, offsite, closed, a question not read, turned away, lost answer, signed out, and the readers on LinkedIn's real reply). L4 is one real apply through the runner.

## 6. Risks
- LinkedIn is strict about automation. Measured 18 Dec: Node's own client through a residential address gets 404 for every path (robots.txt too) and 429 for a job page; the same cookies sent from Node ended the session. So every call is the window's own fetch. Caps are low and a 999/429 pauses LinkedIn for 48 h.
- The new web's screen format (RSC stream) may change without notice: the reader fails closed (nothing sent).
- Dropdown answers: their value format is read only where LinkedIn's starting value shows it.

## 7. Tasks
See [TASKS.md](TASKS.md): L1 connect, L2 direct apply, L3 jobs, L4 one real apply through the runner, L5 in-app connect, L6 the app's mock routes.

## 8. Decisions closed with the owner
- 18 Dec: build it; requests, not the page; the person signs in in our Chromium; LinkedIn's session saved like Naukri's.
- 18 Dec: "full permission to apply to all the jobs" on Nitin's account, used for three fitting test applies with truthful answers.

## 9. Sources
The browser pane session of 18 Dec (network reads, the page's own submit body captured once). Notes: side-session note `linkedin-easy-apply-protocol.md`.

## 10. Product: jobs, phone sign-in, feed (L5, L7-L9; owner, 19 Dec)

The owner, 19 Dec: "productize linkedin apply ... from ingest to apply end to end". Decisions: jobs from LinkedIn's public search by our shared reader, not users' accounts; phones sign in on LinkedIn's own login page streamed to them.

### 10.1 Jobs: the public search (L7)
- LinkedIn's signed-out search `/jobs-guest/jobs/api/seeMoreJobPostings/search` with `f_AL=true` (its own Easy Apply filter), India (`geoId 102713980`), newest first, `f_TPR` the bucket's job age, `f_E` the levels for the candidate's years (`linkedinLevels`: 0-1 year entry; 2-3 entry and associate; 4-7 associate and mid-senior; more mid-senior). Ten cards a page. The job page `/jobs-guest/jobs/api/jobPosting/<id>` gives the description, seniority, employment type and posted time. Read 19 Dec: 10 cards and a 4,468-character description through the reader's own address; the public job page does not mark Easy Apply, so the search's filter is what does.
- Measured 19 Dec against Foundit's LinkedIn links: of 201 read, 30% Easy Apply and 30% already closed, and knowing Easy Apply needs a signed-in read per job. The public search is 100% Easy Apply and as fresh as LinkedIn.
- The shared reader as Naukri's (`apply/sites/reader.ts`): its own signed-out window through an address of its own (`egressFor("reader-N-rotation", "linkedin")`), buckets from connected users' profiles (`planLinkedinSearches`: the tracks' phrases plus "ai engineer" for ml_ai, then the current title), caps `shared_readers.linkedin`, a refusal (429, 999, 403, the sign-in wall) or a check pauses it 24 h. It opens the page and takes the HTML that page is (`readPublicPage`); never a user's account or cookie, never a signature. Jobs unseen 14 days close; a job read closed at apply time closes then.
- A new address every 5 reads (owner, 19 Dec; rules `requests_per_address`, `apply/sites/reader.ts rotatingWindow`): the first live run answered 429 after 15 reads on one address and paused. The window opens on LinkedIn's `robots.txt` (about 130 KB a window, not 1 MB), and a refused read moves to a new address and is tried there, up to 3 new addresses (`retries_per_read`); refused on all, the run stops and the reader pauses 3 hours. Measured 19 Dec: from the laptop 15 reads, 3 first refusals, all read on one retry; from the container one retry was not enough (6 reads, then a page refused on two addresses), hence 3.
- LinkedIn's level filter is loose (an "entry" search returns some senior titles): the feed's score and the swipe's `experience_gap` rule keep those out, as in the 50-job run (3 refused).

### 10.2 Phone sign-in (L5)
- LinkedIn has no text-code login. `SITE_INFO.linkedin.codeLogin = false`, driver `loginId: "none"`: `connect.ts` opens the stream with no OTP handlers, so the relay's `open` says `otp: false` and the phone shows LinkedIn's own login page from the first frame. The user types their email, password and any LinkedIn code there themselves; the relay passes the keystrokes to that page only. Nothing typed is stored, logged or screenshotted; no number is kept (none was entered by us).
- Signed in when `li_at` is set and `/voyager/api/me` answers 200 (`linkedin.ts waitForSignIn`); then the LinkedIn cookies are sealed as every site's.
- Copy: the consent sheet says the user signs in on LinkedIn's own page and we never keep what they type; the push and the expired screen drop "code".

### 10.3 Feed and fresh jobs (L8)
- A connected user's feed shows LinkedIn jobs once the web has `ENABLE_LINKEDIN=1` (`match.ts feedBoardsFor`); they are scored like every job (description, embedding). LinkedIn jobs stay out of public search and public counts until L9 decides otherwise (`search.ts HIDDEN_SOURCES`, `private-sources.ts`).
- Fresh: the reader's buckets come due every 4 to 12 hours by how many users share them; each read asks only for the days since the last.
- The mark: LinkedIn's icon in `public/boards` (to download with the owner's OK); until then the hairline letter.

### 10.4 Going live (L9)
Land, deploy, then the switches: the screen worker `ENABLE_LINKEDIN=1 ENABLE_LINKEDIN_APPLY=1 LINKEDIN_READER=1` (the applies and the reader need its window), the web `ENABLE_LINKEDIN=1`. Caps as `signed_in_sources.linkedin` (15 a day, 4 minutes apart). Measured 19 Dec, 50 jobs back to back on one account with no gap: 31 sent, then LinkedIn answered 429 on the 45th and the account paused itself 48 h as designed; the pace is the guard, not a nicety. One job (LinkedIn's own, 92 questions) asked a list or date question, which the adapter does not answer yet.

