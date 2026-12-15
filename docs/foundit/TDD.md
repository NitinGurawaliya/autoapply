# Foundit (formerly Monster India): source and apply, design

Status: research done 13 Dec 2026, decision open with the owner (section 11). Nothing is built. Owner's ask (13 Dec): "run
foundit in the browser and see its security checks … decide Foundit's architecture and cost scalability … a cost
efficient architecture that works fast and scalable". Measured in the browser pane on the owner's signed-in account,
with a few plain requests from the laptop. No apply was clicked, and no check was answered or bypassed.

## 1. Goals and non-goals

Goals: decide whether Foundit is worth a source of its own; if it is, find the cheapest way to get its new jobs each
day and to apply to them; and give numbers for cost, speed and scale to 100 and 1,000 users.

Non-goals: building anything; applying on Foundit; LinkedIn (a separate decision, though section 2 shows it is the real
question behind Foundit).

## 2. Facts the design rests on (measured 13 Dec)

**2.1 The site.** foundit.in is a Next.js site behind **Akamai Bot Manager**: the `_abck`, `bm_sz`, `bm_sv`, `bm_so`
and `bm_lso` cookies, plus a sensor script served from a random-looking path on www.foundit.in that posts back
(`/DZCy7/…`, 202). This is the same family as Naukri's protection.

**2.2 The calls the page makes**, all same-origin JSON:

| Call | What it gives |
|---|---|
| `GET /middleware/jobsearch?sort=2&limit=15&start=N&query=…&locations=…&experienceRanges=1~3` | The search. The page asks for 15 jobs at a time; `limit` accepts 100. `meta.paging.total` is the result count (India 191,443; Bengaluru 49,116). `sort=2` is newest first. |
| `GET /middleware/jobdetail/<jobId>` | The full job: description, structured experience and salary, all locations, skills, `questionnaire`, `quickApplyJob`, `redirectUrl`. About 76 KB per job. |
| `GET /middleware/canJobApplyV2`, `POST /middleware/jobApplyV2`, `/middleware/applyReply/*`, `/middleware/upload-resume` | The apply flow for Foundit's own jobs (paths read from the page's script; nothing was called). |
| `/middleware/auto-apply` | Foundit's own auto-apply feature. |

A search row already carries what routing needs: `jobId`, `title`, `companyName`, `locations`, experience and salary,
`createdAt`, `jobSource` (`ORGANIC` or `SCRAPPING`), `quickApplyJob`, `redirectUrl` and `skills`. A search call of 100
jobs weighs about 620 KB, because every skill comes with its synonyms.

**2.3 Most of Foundit is not Foundit's.** `jobSource` is `SCRAPPING` (`jobFrom` `MOIN_OPERIA`, `SYNDICATE`) for 93–99%
of rows. Those jobs are copied from LinkedIn or company career sites, and Apply sends you there. Where Apply goes, by
sample:

| Sample | Apply on Foundit | LinkedIn | Oracle HCM | Workday | Other company sites | Our other boards |
|---|---|---|---|---|---|---|
| India, newest 600 (last 23 h) | 7% | 52% | 15% | 3% | 23% | 0 |
| Bengaluru, newest 500 | 1% | 76% | 1% | 1% | 21% | 0 |
| Bengaluru freshers, 500 | 1% | 78% | 1% | 1% | 19% | 0 |
| "sales executive", 500 | 4% | 87% | 0 | 0 | 9% | 0 |
| jobsinblr's Foundit jobs, 30 | **0** | 83% | 3% | 3% | 10% | 0 |
| Today's-jobs sitemap, 30 | 3% | 0 | 13% | 7% | 77% (Axis Bank on Ripplehire alone 47%) | 0 |

**Verified on a larger sample (13 Dec, 5,727 unique jobs from 82 newest-first searches across 12 roles and 8
cities):**

| Where Apply goes | Jobs | Share |
|---|---|---|
| LinkedIn | 3,818 | 67% |
| A Foundit page or Monster event page, with no employer address (`/event/triumph` 229; empty 420) | 649 | 11% |
| Apply on Foundit (`ORGANIC`) | 640 | 11% (Cognizant 99, Infosys 60, LTM 49, then staffing firms) |
| A company's own site (Infosys 77, careers.oracle.com 58, Hyatt, State Street, Aon, Alstom, amazon.jobs and others) | 348 | 6% |
| Oracle HCM (`*.oraclecloud.com`) | 157 | 3% |
| **Boards we apply on: Workday 93, SmartRecruiters 10, Lever 6** | 109 | **2%** |
| Ripplehire and Taleo | 6 | 0.1% |
| Greenhouse, Ashby, Workable, Zoho Recruit, Keka | 0 | 0 |

Of the 107 job-board links we could parse, **103 point to companies we already read** (Wells Fargo, State Street,
Salesforce, Adobe, Experian, NielsenIQ, Coupa, Paytm, Meesho and others). 57 of those jobs are already in our pool; 46
are not yet, because the board ingest reads each company on its schedule and Cloudflare refuses some Workday sites.
Only 3 career sites were new to us: `equiniti.wd3/Opportunities`, `fil.wd3/001` and `avnet.wd1/External`. So
Foundit adds almost nothing on the boards we apply on.

"Other company sites" are mostly Ripplehire, Infosys, Taleo, SuccessFactors, amazon.jobs and the like. Foundit's own
jobs (`ORGANIC`, `quickApplyJob` 1) are 1–7%. Some ask screening questions (`questionnaire` true) and they skew
towards sales, support and staffing firms.

**2.4 Plain requests from a server.**

| Request | Answer |
|---|---|
| `/middleware/jobsearch` without the browser's cookies and headers | `400 {"message":"content negotiation failed"}` |
| `/middleware/jobdetail/<id>`, the same way | 400 |
| A job page `/job/<slug>-<id>` | **403 Akamai "Access Denied"** |
| A search page `/srp/results?…` | 200, about 246 KB of HTML shell with no jobs in it; the jobs come from the API above |

`robots.txt` disallows `/middleware/`, so the API is for the page's own script, not for crawlers. It allows the
sitemaps:

- `/xmlsitemap/todays-jobs-sitemap.xml` is public and free: 1,436 job addresses on the afternoon of 13 Dec. The job id
  is at the end of each address, but it gives no apply target.
- `/xmlsitemap/sitemap-index.xml` lists search-page sitemaps by skill, city and company.

**2.5 jobsinblr's Foundit jobs** (about 40,700 listed, the largest source on its hubs). Each record carries title,
company, city, posted date, a full description and one apply link: the Foundit job page (`…-<foundit jobId>`), never
the company's own. Resolving that id on Foundit showed 0 of 30 applicable on Foundit and 83% going to LinkedIn.

**2.6 Weight.** A full search page in Chrome moved about 1.8 MB from foundit.in alone (the page shell, its scripts and
the API responses), plus advertising. A lean window (no images, media or ad hosts, as our Naukri reader runs) should
come to 0.4–0.8 MB a page; this is an estimate, not measured. A job detail call is 76 KB.

## 3. Options and decision

Daily volume assumed from jobsinblr's 14-day window (40,700 across 25 cities): **about 3,000 new Foundit jobs a day**,
of which about 7% to 11% (200–330) can be applied to on Foundit itself (the 5,727-job sample: 11%).

| Option | How | Proxy per day | What we get per day | Cost, scale, risk |
|---|---|---|---|---|
| **A. jobsinblr only** | Read jobsinblr's Foundit records (already permitted, already walked twice a day). | 0 | ~3,000 jobs with descriptions, but each links only to Foundit. Without resolving the id we cannot tell LinkedIn from Foundit's own apply, so nothing is applicable. | Free and fast, but it cannot route a job. On its own it is useless for applying. |
| **B. Shared signed-out reader, like Naukri's** | The stealthy Chrome in the `wingman-naukri` container, through its own residential proxy. It opens Foundit search pages newest first (`sort=2`, freshness filter), takes the `/middleware/jobsearch` responses the page itself fetched, keeps only `ORGANIC` jobs, and reads their detail by opening the job page. | Search pages: 3,000 / 15 per page = 200 pages × 0.4–0.8 MB = 80–160 MB. Job pages: about 200 × 0.5 MB = 100 MB. **0.2–0.3 GB a day, 6–9 GB a month.** | 200–330 Foundit-apply jobs a day, plus 15–23% Oracle and Workday routes found for free in the same rows. | Same pattern and caps as Naukri (`shared_readers`). It does not grow with users: one reader serves everyone. Risk: Akamai checks, which pause the reader for 24 hours as on Naukri. |
| **C. Plain HTTP to the API** | Node `fetch` to `/middleware/jobsearch` with `limit=100`. | ~20 MB | All 3,000 rows. | Ruled out. Plain requests are refused (400 and 403), robots disallows `/middleware/`, and getting past that means copying the browser's cookies and sensor data, which is evasion. |
| **D. Each user's own signed-in session** | Read and apply through each connected user's Foundit account, as Naukri applies do. | Grows with users | The same as B, in each user's window. | Needed for applying anyway. As the *reader* it multiplies proxy cost by users for the same public jobs, so it fits applies only. |

**Proposal: B for reading Foundit's own jobs, kept small, plus D for applying. A is used to find which companies are
active. C is never used.**

- The reader reads only Foundit's own applicable jobs (`ORGANIC`). The other 93–99% are LinkedIn or company-site copies
  that Foundit's own Apply cannot send.
- The same rows also name each job's company career site (Workday, Oracle HCM, Ripplehire). Those career sites go to
  board discovery (`discover-jobsinblr`'s `seedsFromText`), and we read the companies' own boards directly.
- Applies to Foundit's own jobs go through the user's own signed-in account: connect the account (phone number and the
  code Foundit texts), use the user's own proxy, call `canJobApplyV2` then `jobApplyV2`, and answer the questionnaire
  with the existing answer rules. This is the Naukri apply pattern, with no new principles.

## 4. Architecture (if B and D are approved)

- **Reader:** a `foundit` entry in `config/rules.json` `shared_readers` (pages per day, details per day, buckets), and
  buckets built from the same search plan as Naukri's (`naukriBuckets.ts` keywords, cities and bands). The bucket's
  first page is newest first with a 1-day freshness filter. The store is `storeSiteListings("foundit", …)`.
  `applyKind` is "site" for `ORGANIC`, "board" when `redirectUrl` is a board we apply on, otherwise "none" and not
  stored. Runs in the existing container on the same proxy, recorded in `ProxyWindow` and `ReaderRun` with
  `site='foundit'`.
- **Apply:** a `foundit` site adapter beside `sites/naukri`: OTP connect, the session sealed as Naukri's, the apply
  through the page's own calls in the user's window.
- **Discovery:** the career-site addresses in the rows feed board discovery.
- **Not needed:** a new queue, table or worker. These are the Phase K pieces with a second site.

## 5. Costs at scale

| Users | Reader proxy | Apply proxy | Total proxy |
|---|---|---|---|
| Now (3 connected) | 6–9 GB a month (fixed; capped lower to start, e.g. 2 GB) | ~0 | 2–9 GB a month |
| 100 | 6–9 GB a month (fixed) | ~1–3 MB a page × 4 pages × applies (e.g. 1,000 a month = ~10 GB) | 15–20 GB a month |
| 1,000 | 6–9 GB a month (fixed) | ~100 GB a month at 10,000 applies | ~110 GB a month |

**The reader cost does not grow with users; the apply cost does, as on Naukri.** To start, cap the reader at about
70 MB a day (60 search pages, 30 job pages), the size of Naukri's reader after the 12 Dec cuts. That still finds every
new Foundit-apply job in the main cities, since those are only 200–330 a day.

## 6. Risks

- **Akamai on the reader:** as on Naukri, it stops at a check and pauses. A check is never answered.
- **Small yield:** 200–330 jobs a day, skewed to sales, support and staffing firms, which suits the non-tech users we
  discussed on 13 Dec more than today's tech users.
- **Questionnaires:** these go through the guess-and-send rules (ARCHITECTURE 6.19); the sensitive keys are never
  guessed.
- **LinkedIn is the real supply behind Foundit:** 52–87% of its rows. Taking those means a LinkedIn decision, not a
  Foundit one.

## 7. Tasks

None yet. Once section 11 is decided, the tasks are: F1, the reader (rules, buckets, store, test against a recorded
search response); F2, the discovery feed from the rows' career sites; F3, OTP connect and the apply adapter, tested on
a mock form first.

## 11. Open questions for the owner

1. Build the Foundit reader (option B) for its 200–330 own jobs a day, or skip Foundit and spend the effort on LinkedIn,
   which is where 52–87% of Foundit's rows point?
2. If B: a reader budget of 2 GB a month to start?
3. Foundit applies through the user's own account (OTP connect), the Naukri way: yes?
4. The Oracle HCM and Ripplehire career sites in Foundit's rows (15–25%): add apply adapters for them later?

## 12. Sources

Measured in the browser pane on 13 Dec 2026: the network log of `/srp/results`, and the search and job-detail
responses called from the page on the owner's account (about 30 searches of 100 rows and 60 job details, 300 ms
apart). One plain Node request each to the search API, the job-detail API, a job page, a search page, `robots.txt` and
the sitemaps. jobsinblr's public API (hubs and `/<id>/public`).

## 13. Apply directly, without a browser: can Naukri's direct design work on Foundit? (owner, 14 Dec 2026)

The owner asked whether Naukri's direct apply (docs/naukri/TDD.md 13.18–13.21) can work for Foundit, and if not, how
to apply from cloud workers with very little proxy data. The Naukri design sends the site's own apply requests with
the user's sealed session, through the user's own proxy, with no browser, and opens the browser only when unsure.

### 13.1 V2, static: the apply as Foundit's own page sends it (14 Dec)

Read from the job page's own scripts (`/job-detail/_next/static/chunks/*`). Nothing was pressed and nothing was sent.
The only call made was `canJobApply`, which the page also makes. **Wrong, corrected in 13.7:** `canJobApply` applies; that call applied to a job on the owner's account.

- **The job page is its own Next.js app** under `/job-detail`. Every call goes to its own backend-for-frontend on the
  same host: `bffApiUrl(name) = /job-detail/api/<name>`.
- **Is this job open to apply?** `GET /job-detail/api/canJobApply?jobId=<id>` **applies** (13.7; not a read), about 3.2 KB:
  `{status, apiResponse:{job:{jobId, title, questionnaire, …}, nextActionRequired:{…}, responseType}}`.
- **The apply.** `POST /job-detail/api/jobApply[?utm_source=…&<the page's own query>]`.
  - The only header is `Content-Type: application/json`. The auth is the cookies the browser sends with it.
  - Body by step:
    - first apply: `{job:{jobId}}`;
    - with screening answers (type "QA"): `{job:{jobId}, answers:[{question, type, questionNumber, answer}]}`;
    - choosing a profile (type "MP"): `{job:{jobId}, profileId}`.
  - A redirect job (type "RF") posts to `/job-detail/api/jobApplyAOR` with
    `redirectFlowUserDetail {name, email, mobileNumber{countryCode, mobileNumber}}`.
- **How the page reads the answer** (its `jobApplyResponse` handler):
  - `200` with `apiResponse.result.nextActionRequired.actionType` empty: applied. With `APPLY_REDIRECT_STAGE_NONE` or
    `_ONE`: applied, and the page then shows the employer's own site.
  - `200` with `actionType` `VERIFICATION`, `UPDATE_RESUME_AND_EMPLOYMENT` or `UPDATE_WORK_AUTH`: a profile popup
    first. That popup is the only place reCAPTCHA appears (`isRecaptchaEnabled` from `recaptchaV2Switch`, which is
    "true"), beside the mobile and email codes `getMobileOTP`, `verifyMobileOTP`, `getEmailOTP` and `verifyEmailOTP`.
  - `400` with `apiResponse.payload.result.next`:
    - `SCREENING_QUESTIONNAIRE`: questions `{question, type, questionNumber}`, answered as plain text and re-posted;
    - `MULTIPLE_PROFILES`: pick `profileId`;
    - `INCOMPLETE_PROFILE`: a profile popup;
    - `APPLY_REDIRECT_STAGE_NONE` with `job.redirectUrl`: the RF form.
  - `401`: sign in again.
- **Nothing in the apply is made by the page:** no reCAPTCHA token, no signature, no fingerprint field. The body is
  the job id plus the user's own answers.
- **The session.** `MSSOCLIENT` is a 36-character id that lives 364 days, and the page reads it as "signed in"
  (`getCookie("MSSOCLIENT")` before `userdetails`). There is no short-lived token and no refresh step like Naukri's
  `nauk_at` and `nauk_rt`. Cookies the page's script cannot see (http-only) may exist too; V1 will show.
- **Akamai Bot Manager** (`_abck`, `bm_sz`, `bm_sv`, and the sensor posts to `/DZCy7/…`) fronts www.foundit.in, so it
  also fronts `/job-detail/api`. A plain request without the browser's cookies got 403 on a job page and 400 on
  `/middleware`. Whether the apply call takes the user's sealed jar from a worker is the V1 question below; Naukri's
  takes it.

### 13.2 Verdict on the three tests

1. **A plain request we can read:** passes. The apply is JSON in and JSON out on the site's own backend.
2. **Nothing the page computes:** passes for the apply, the screening questions, the profile choice and
   `canJobApply`. It fails only on Foundit's profile popups (`VERIFICATION` and the nudges), where reCAPTCHA can be
   on. Those go to the browser and the user, never to us.
3. **Auth we legitimately hold:** passes, if the user signs in on Foundit's own page in our window (as Naukri's
   connect does) and we keep the sealed cookies. The session lasts a year, and there is no refresh for us to call.
   - **Open:** how a user signs in. The sign-in page offers Google, a password and a code (counted on the page);
     the bundle for that page did not load here.
   - Our rule allows only the user's own phone number and code (OTP connect), or the user's own steps on the site's
     page streamed to them. We never type a password.

**Conclusion: Foundit can use the same direct design**, with fewer moving parts than Naukri: no chat bot, no token
refresh, and questions as plain text. The fallback is the browser window for anything the direct path does not read.
One thing is unproven until V1 is run: whether Akamai takes the sealed jar from the worker through the user's proxy.

### 13.3 Design (as docs/naukri 13.19, the parts that differ)

- **`sites/founditDirect.ts`**: opens the sealed jar (`browser-state/<user>/foundit.json`) and the user's own proxy
  (`egressFor`, `proxy-forwarder`). It sends Node `fetch` with the page's own headers (the same `User-Agent` as the
  window that signed in, `Content-Type`, `Origin`/`Referer` of the job page), records the bytes as `ProxyWindow`
  site `foundit-direct`, and keeps `Set-Cookie` for the run only. It never saves Akamai's cookies back: the Naukri
  sign-out bug, 13.20 there.
- **Sequence**, after `runGate` and `check('submit')`, the same governance as the window:
  1. `canJobApply`. A non-empty `nextActionRequired`, or `isApplied`, leads to the fallback or to "already applied".
  2. `submit_attempt`, then `jobApply {job:{jobId}}`.
  3. On `SCREENING_QUESTIONNAIRE`: each question goes through `resolveForm` (guess and send; sensitive keys never
     drafted; `needs_input` when nothing answers it), then `jobApply` again as type "QA" with the answers.
  4. On `MULTIPLE_PROFILES`: the active profile, as the page picks it.
  5. A `200` with empty `nextActionRequired` is sent. Foundit's JSON is the evidence.
- **Falls back to the window:** no jar; a non-http proxy; 401, 403 or 406; HTML instead of JSON; a timeout;
  `VERIFICATION` or any nudge; `INCOMPLETE_PROFILE`; the RF form (it asks for name, email and mobile, which the
  profile has; this needs the owner's yes before it is sent directly); a question type not read. Each fallback
  writes a reason code, as `naukri-direct-report.ts` counts them.
- **Retries:** 502, 503 and 504 resend after 2 s and 6 s. A `jobApply` with no clear answer is resent once:
  `canJobApply` first, and `isApplied` confirms it.
- **Mock:** `src/app/mock/foundit/api/{canJobApply,jobApply}` with `?flow=` set to `instant`, `questions`,
  `profiles`, `verify`, `applied` or `refuse`, plus a smoke script on the Naukri pattern.

### 13.4 Data per 1,000 applies

| Path | Per apply | Per 1,000 | At $7/GB |
|---|---|---|---|
| Direct | about 3 KB `canJobApply` + 3–8 KB `jobApply` (+ about 5 KB with questions) + TLS through the proxy (about 6–10 KB) = **about 15–25 KB** | **about 15–25 MB** | about $0.15 |
| Browser window | the job page shell, its scripts and API calls plus ads: about 1.5–3 MB (to measure on a fresh window; Naukri's is 1.5 MB on average) | **about 1.5–3 GB** | $10–20 |

### 13.5 Before any real apply (needs the owner's go)

- **V1, live and harmless:** with the user's sealed Foundit jar, from the worker, through the user's own proxy, and no
  page:
  1. `GET /seeker-profile/api/rioMe` (the page's own "who am I": 401 signed out, 200 signed in; read 14 Dec);
  2. ~~`GET canJobApply` on a job already applied to~~ (it applies, 13.7; dropped from the check).
  These prove the jar, the proxy and Akamai together.
  **Run 14 Dec (F4): passed.** From Node with the sealed jar through the user's IPRoyal session, no browser: `rioMe`
  200; no Akamai refusal; about 17 KB of proxy a request. Test 3 passes: F5 can be built. The same run's `canJobApply`
  200 (`NORMAL`) was an application sent (13.7).
- **Q1 (owner):** how a user connects Foundit: a code to their phone (OTP), if Foundit offers it, or their own steps
  on Foundit's page streamed to them. Never a password typed by us.
  **Answered by the page (14 Dec, F4):** Foundit offers "Login via OTP": one box for the number, "Send OTP", six code
  boxes, "Submit OTP". Its code request carries an invisible reCAPTCHA v3 token made by the page's own script, so the
  agent types the number and the code on Foundit's page, as Naukri's OTP connect, and the page makes the token. A
  visible check, or Foundit asking which email, is the person's step on the stream. Built: `apply/sites/foundit.ts`.
- **Q2 (owner):** may the RF form (name, email, mobile from the profile) be sent directly, or only in the window?

### 13.6 Tasks (proposed)

- **F4:** a Foundit connect, a sealed jar and V1 (no apply sent).
- **F5:** `founditDirect.ts`, the mock and the smoke script.
- **F6:** a direct apply on an owner-chosen job, behind `FOUNDIT_DIRECT_APPLY`, then the weekly fallback report.

All need the Foundit apply adapter in the window (option D, section 3) as the fallback, so F3 comes first.

### 13.7 Correction: `canJobApply` is the apply (14 Dec)

13.1 read `canJobApply` as the job page's read before Apply. It is the Apply. Evidence, 14 Dec, on the owner's account:
job 70275122 answered `canJobApply` 200 (`responseType` `NORMAL`) to the V1 check, and the next call answered 400
`DUPLICATE_APPLY` ("You have already applied to this job"); nothing else touched the job between. The page agrees: its
apply component takes the `canJobApply` reply as the apply's reply (`setJobApplyResponse(canJobApplyResponse)`), and
on 200 shows "Applied successfully". `jobApply` is only the step after a 400 (questionnaire `QA`, profile choice `MP`,
company form `RF`).

What it cost: two applications sent on the owner's account with no swipe and no `check('submit')`: job 70275122
(V1 check) and, most likely, job 70275205 (the 13.1 read in the browser pane, the job whose page was open; it answered
`DUPLICATE_APPLY` to the first V1 call). The owner was told the same day.

What changes:
- `canJobApply` is called only by the apply adapter, after `check('submit')` and the `submit_attempt` event, as the
  first apply request. No read-before-apply exists on Foundit: "already applied" is its 400 `DUPLICATE_APPLY`.
- `scripts/foundit-v1-check.ts` calls only `rioMe` and says why it must never call `canJobApply`.
- 13.3's sequence becomes: `canJobApply` (the apply) → on 400 `SCREENING_QUESTIONNAIRE` `jobApply` with `answers`
  (`QA`), on `MULTIPLE_PROFILES` `jobApply` with the active `profileId` (`MP`); `RF`, `INCOMPLETE_PROFILE` and the
  profile popups end the run unsent with the reason.
