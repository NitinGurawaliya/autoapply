# TDD — Hirist on the Naukri pattern (Phase K, K16–K19, owner, 27 Nov 2026)

Tasks: [TASKS.md](TASKS.md). Source of truth once landed: ARCHITECTURE §6.20 ("Hirist"). Naukri's design, which this one reuses: [docs/naukri/TDD.md](../naukri/TDD.md) §13.16 (OTP connect) and §13.17 (shared reader).

## 1. Goals and non-goals

**Goals.** Hirist (hirist.tech, an Info Edge tech-jobs portal) works end to end the way Naukri does:
- Its listings are read once for everyone by our own signed-out reader and stored as ordinary `Job` rows.
- A user connects their own Hirist account with the one-time code Hirist sends to their email or mobile.
- A right swipe on a Hirist job applies through that account, at the site's caps and pace.

**Non-goals.**
- foundit and iimjobs. iimjobs shares Hirist's login and can follow on the same connect later.
- Showing Hirist jobs to users who have not connected Hirist.
- A Hirist listing that applies on a company's own site. It is stored with `applyVia` and refused on swipe, as Naukri's are.

## 2. Facts the design rests on (27 Nov 2026)

From public pages, the site's JavaScript and robots.txt only: no API was called and no one was signed in. The owner checked the login form by hand.

- **Pages.**
  - Skills: `/k/<skill>-jobs`.
  - Free search: `/search/<query>`.
  - Categories: `/c/<cat>-jobs`. Cities: `/it-jobs-in-<city>`.
  - A company: `/<company>-careers`. A job: `/j/<slug>-<id>`.
  - Filters: `minexp`, `maxexp`, `loc` (a numeric id), `posting`.
- **The page's own calls.** The page's Next.js code fetches listings from `gladiator.hirist.tech/job/...` (search, category, keyword search, job detail).
  - There is no signature header.
  - The server can ask for a captcha. The page then shows one and resends with `x-captcha-response`.
  - The HTML itself carries no listings.
- **Fields.**
  - `id`, `title`, `companyData`, `locations`, `minExp`/`maxExp`, `minSal`/`maxSal`/`hideSal`, `createdTime`, `tags` (skills).
  - `applyUrl`, set when the job applies on an external page.
  - The description comes from the detail call.
- **Login** (owner's screenshot, 27 Nov). "Login here": one field, "Email or Mobile Number", with "You will receive one time password on this", then a "Get OTP" button.
  - The page also has "Use Password to Login", "Continue with Google" and "Continue with Apple". We use only the OTP path.
- **Apply.** On the portal: Apply, then screening questions (`/job/[id]/screening`), then review (`/review-apply`).
- **Protection.** Plain nginx, with no Akamai or Cloudflare cookies. The app has its own captcha state.
- **robots.txt.** `Crawl-delay: 10`. `/k`, `/c`, `/j` and `/search` are not disallowed.
- **Terms.** They forbid crawling, as Naukri's do (see naukri TDD 13.17 Risks).
- **Scale.** Tech only, about 27k job URLs in the sitemap.

## 3. Options and decision

Hirist follows Naukri: one shared signed-out reader for listings, and each user's own account for applies, decided by the owner on 27 Nov ("following the same principle"). To get there, the Naukri-only seams become a per-site **driver**, so that Hirist is one more driver rather than a copy of every module.

## 4. Architecture

### 4.1 Site drivers
`src/modules/apply/sites/drivers.ts`: `driverOf(site)` returns a `SiteDriver` in three parts.
- **reader:**
  - the front page;
  - how a search is made into a URL;
  - which of the page's own calls carries a search or a job, and how its JSON becomes `SiteListing`s;
  - page size, an empty search, page stops;
  - which listings are worth a job page;
  - the search vocabulary and the company search.
- **login:**
  - the login id (mobile or email);
  - `sendCode`, `enterCode`;
  - signed-in detection;
  - the first name.
- **apply:** read the job page, press Apply, answer, and read the site's reply.

`read.ts` holds the shared `readCall` (wait for the page's own call, map its status: challenge, refused, needs sign-in, error). Naukri's driver wraps today's functions unchanged.

### 4.2 Reading (as naukri 13.17)
- **Buckets.** Search buckets come from users connected to Hirist. Company buckets come from the owner-approved list of 808 names, read on `/<company>-careers`.
- **Running.**
  - The `reader-plan` tick plans both sites. `reader-run` windows are serial across sites, so a Naukri window and a Hirist window never overlap.
  - The proxy owner name is `reader-N-R` with the site in the session hash, so Hirist reads from an address of its own.
- **Caps** (`config/rules.json shared_readers.hirist`):
  - `seconds_between_pages` at least 10, from robots.txt;
  - 120 pages and 100 job pages a day;
  - a pause after a check.

### 4.3 Connect (as naukri 13.16)
- The user types their email or mobile, and the code Hirist sends, in our app. The agent enters both on Hirist's own login page in our window. A captcha there is the user's step, on the streamed page.
- The login id is sealed like Naukri's number and deleted on Disconnect. The code is held in memory for that sign-in only.

### 4.4 Apply (as naukri K4)
- The `apply-site` queue, the gate (connection, daily cap, pace) and the answer engine are unchanged.
- The Hirist driver reads the job page and presses Apply. It answers the screening with the user's answers (sources and the guess rules as everywhere), then reads Hirist's own reply.

### 4.5 Env
- `HIRIST_READER=1` on the worker with a screen.
- `ENABLE_HIRIST=1` on the web and the worker: jobs show to connected users, and connect is offered.
- `ENABLE_HIRIST_APPLY=1` after the owner's first real apply.

The Naukri names stay as they are. `src/lib/site-flags.ts` reads `ENABLE_<SITE>`, `ENABLE_<SITE>_APPLY` and `<SITE>_READER` for every site.

### 4.6 Code map
- **New:**
  - `apply/sites/read.ts`, `drivers.ts`, `hirist.ts` (reader and login), `hiristApply.ts`;
  - `jobs/fetchers/siteListing.ts`, `hirist.ts`;
  - `lib/site-flags.ts`;
  - `app/mock/hirist`;
  - `scripts/hirist-*.ts`.
- **Changed:**
  - `sources/sites.ts`;
  - the reader, ingest, connect, relay, gate and lean code;
  - `runner.ts`;
  - `jobs/{boards,pool,match,ingest}.ts`, `lib/queue.ts`;
  - `config/rules.json`.

## 5. UI
- Account shows a Hirist card beside Naukri's: connect with "Email or mobile number", then the code.
- The feed and job page show "via Hirist" as they show "via Naukri".
- No new screens.

## 6. API
Unchanged: `/api/sources/[site]/*` takes `hirist` once it is in `SITES`.

## 7. Testing
- **Offline, all PASS:**
  - `hirist-listing-test`: JSON to `SiteListing`.
  - `hirist-reader-test`: fake page windows, the incremental stop, the company filter, check to pause and a new address, budgets.
  - `hirist-connect-smoke`: the mock login page.
  - `hirist-mock-smoke`: a test profile applies on `/mock/hirist`.
- **The Naukri checks must still print PASS:** `naukri-reader-test`, `naukri-listing-test`, `naukri-adapter-test`, `naukri-lean-test`.
- **Live, in the screen image:** one reader window, and a dry run on 3 real jobs that presses nothing.

## 8. Rollout
K16 → K17 → K18 → K19, each pushed to `main` and the screen image rebuilt. Flags in the order of 4.5.

## 9. Risks
- Hirist may show its captcha to the reader. The window stops, the reader pauses 24 hours and moves to a new address.
- Hirist's terms forbid crawling.
- The OTP page may change. It is caught by `pageStop` and by a connect that fails with the page's own message.

## 10. Tasks
[TASKS.md](TASKS.md): K16 site drivers, K17 Hirist reader, K18 Hirist connect, K19 Hirist apply.

## 11. Decisions closed with the owner (27 Nov 2026)
1. Hirist follows Naukri's principle: a shared signed-out reader, and applies through the user's own account.
2. Foundit is left out for now.
3. Hirist jobs show only to users who connected Hirist.
4. Connect is by OTP on Hirist's own page ("Email or Mobile Number", "Get OTP"). No password, no Google.
5. Reading and apply are planned together and built in order.

## 12. Sources
- `hirist.tech/robots.txt`, `/terms`, `/k/python-jobs` and its Next.js chunks on `js-static.hirist.tech`, and `new_sitemap_index.xml`, all read 27 Nov.
- The owner's screenshots of Hirist's login form and of myjobb's Hirist connect.

## 13. Direct-call apply: the V2 spike and its design (owner, 14 Dec 2026)

The question Naukri's direct apply (naukri TDD 13.18–13.21) answered for Naukri, asked for Hirist: can a Hirist apply go as Hirist's own requests, with the user's sealed session, through the user's own proxy, with no browser, so it can run on a cloud worker on little proxy data. Tasks H1–H4 in [TASKS.md](TASKS.md#h1).

### 13.1 First: Hirist moved to hirist.com
One signed-out GET each, 14 Dec: `https://www.hirist.tech/` answers **301** to `https://www.hirist.com/`; the old API host `gladiator.hirist.tech/job/search` answers **404**; the page's code now calls `gladiator.hirist.com` (61 places in the bundles) and `js-static.hirist.com`. Our code still says `hirist.tech` (`sources/sites.ts SITE_INFO.hirist.domain`, `loginUrl`, `homeUrl`; `hiristApply.ts DETAIL_CALL`, `QUESTIONNAIRE_CALL`, `APPLY_HOST`). What it explains:
- The reader read listings until 30 Nov; every `ReaderRun` since 1 Dec (about 40 a day, last 12 Dec) ends "error" with nothing listed ("Hirist's page did not load its listings"): it waits for `gladiator.hirist.tech`. So the move was between 30 Nov and 1 Dec. The reader is left alone (owner, 7 Dec: Hirist not live).
- The one Hirist connection has been `needs_signin` since 2 Dec 17:29 ("Hirist showed the job signed out"): the saved cookies are on `.hirist.tech`, which `hirist.com` never receives. Every saved Hirist sign-in is spent; a user connects again on `hirist.com` (H1).
- So no path applies on Hirist today, the window included, and the live check (V1) waits for H1.

### 13.2 V2: what the page sends (static, signed out, 14 Dec)
Read from the bundles `www.hirist.com/j/<slug>-<id>` loads (build `production/30.0.5`, build id `Fdnqd-HPYwZIYtNYVLfE0`, on `js-static.hirist.com/production/30.0.5/_next/static/`), and the lazy chunks they name (`webpack-8607de1c0249d514.js`'s chunk map): 231 files, 7.6 MB, saved outside the repo. Nothing pressed, nothing signed in. The chunk names below are the evidence; find each place by the quoted string.

**The API client** (`pages/_app-23d8660377733d49.js`, module `67015`, `c.Z.create({baseURL, timeout:3e4, withCredentials:!0})`):
- Auth is the browser's cookies only (`withCredentials`): no `Authorization` header, no signature, hash or timestamp header on any gladiator call.
- Its request interceptor adds `ref`, `referenceText`, `pref` and `refPool` params only when the page's own URL query has them (a campaign link), and `x-page-url` / `x-vid` headers only on reads (`/detail`, `/similarjobs`, `/category/`, `/recruiterfeed/`, `/keyword/`, `/jobfeed`, `/top-jobs`, `/similar-company-jobs`). None on an apply.
- Its response interceptor: **406** → `GET https://gladiator.hirist.com/auth/refresh` (cookies) and the call once more; a 406 from the refresh → `POST /user/logout`. **418** → logout. **401** → the page goes home (signed out). This is the site's own refresh, as Naukri's `login-status`.
- `GET /auth/validate` (cookies, `Cache-Control: no-cache`; module `60299` `validate`) answers `{token, seekerId, type}`: `token` (`LT = "token"`, module `21094`) is a JWT the page keeps in its store (`Auth/set_auth`); `/auth/refresh` answers a new one (`length > 150`, three dot parts). It is used only to sign in to the screening service (below).

**The apply** (module `75944` in `_app`, `jobApply`; pressed from chunk `19921-9ed57361815eb1e4.js`, function `J`, search `g.Z.jobApply({jobId:e.id,coverLetter:r})`):
- `POST https://gladiator.hirist.com/job/apply?jobcode=<jobId>`, JSON body `{ coverLetter: <profile.coverLetterId> }` (absent for a user with no stored cover letter, so `{}`).
- Success: 2xx with `message` ("Job Applied Successfully"); the page then goes to `/job/applied?jobId=<id>` (our window's "sent" signal). Refusal: `response.data.error` `{ name, message, statusCode }`; `name: "JOB_ALREADY_APPLIED"` is already applied; any other 400 shows `error.message`.

**Before the apply, the page's own order** (chunk `19921`, functions `M` → `T` → `q` → `J`):
1. Not signed in: the login drawer. Signed in with no email: nothing.
2. A user whose functional area is id 1 or 6 gets the "Functional area required!" nudge, at most once a day (`localStorage functionalAreaModalLastShown`), and the press stops there. A page-only nudge: nothing is asked of Hirist's server. (This is what the window met on 28 Nov.)
3. On a phone-width page only (`checkEligibility` is the layout's `isPhone`: chunks `69696.d61db188cac3aa65.js` `checkEligibility:i4`, `84467.f7e3f8cb28ce35c5.js` `checkEligibility:n7`), `GET /job/check_apply?jobcode=<id>` → `{ data: { canApply, redirectTo, message, completenessSerialize, missingFields } }`. `canApply` or `redirectTo: "AV_REQUIRED"`: go on. `"JOB_ALREADY_APPLIED"`: reload. `RESUME_MISSING`, `PERSONAL_DATA_MISSING`, `EDUCATION_DATA_MISSING`, `PROFESSIONAL_DATA_MISSING` (with `missingFields`, e.g. `functional_area`, `notice_period`, `current_ctc`): to the registration wizard (the K20 case). On a desktop-width page (our window's) this call is never made: the same profile check is the page's own, from the profile it already loaded (`q`, `completeness.profileStatus`).
4. A job with `assessmentFlags` and not `assessmentCompleted` → `/job/<id>/screening`; a job with `mediaResume` (1: audio or video required, "Round Zero") and no audio or video on the profile → the same page, for a recording.
5. A job with `applyUrl` (not confidential): `jobApply`, then the company's page opens (our reader stores these as `applyVia` and the swipe refuses them).
6. Otherwise `jobApply`.

**The screening** (route chunk `9737-9fc5f837bcef6968.js` renders `ScreeningJobSeeker` from chunk `2958.be9bb87cf94cc407.js` with `seekerId`, `associationPublished: <jobId>`, `mode: "prod"`, `assessmentLoginToken: <the validate token>`):
- Its own client: `baseURL "https://assessmentapi.hirist.com/v1"`, `withCredentials`, no other header.
- `POST /login` `{ userId: <seekerId>, token: <JWT>, type: "j" }`, then `GET /questionnaire?associationPublished=<jobId>&invocation=1&seeker=<seekerId>` → `data[0].sections[0].questions[]` of `{ id, question, type, mandatory, answerOptions[], identifier, placeholderValues }` (no data: error `E01` "Assessment Not Found", the page applies).
- Types (`ed = {1:"Multi",2:"Single",3:"Yes/No",4:"Short",5:"Long",7:"Numeric"}`). Answers as the controls write them: Multi an array of option indexes; Single the option's index; Yes/No `0` Yes, `1` No; Short and Long the text; Numeric a number (`current_salary` and `expected_salary` up to 9999.99, in lakhs). `identifier` names a profile field (`current_salary`, `expected_salary`, `notice_period`, `location`, `skill`) the page prefills from the profile.
- Submit: `POST /questionResponse` `{ questionnaireId, seeker, assessedOn: <ISO now>, associationPublished, invocation: 1, version: 1, sections: [{ id: 0, questions: [{ id, answer }] }], profileUpdateCheckbox: 0|1 }` (1 adds `screeningProfileData` and the page then writes those answers into the user's Hirist profile, `user/profile/v2`); then gladiator `POST /job/assessment_complete?jobcode=<id>` `{}`; then `jobApply`. The review page (chunk `82385-f3e0045858b5e8ac.js`) shows the answers from `GET /job/assessment?jobcode=<id>`.

**Bot checks.** Hirist's own reCAPTCHA v2 (`BotDetection` slice, module `67876`; site key `6Ld5gC8t…`) is wired only to the job-detail and similar-jobs reads (`pages/j/[jobslug]-0d79f319256c57c3.js`, search `x-captcha-response`): a 403 with `error.code "FORBIDDEN"` shows the check, and the read is sent again with `x-captcha-response`. No apply, check, screening or auth call carries a check token. No Akamai or Cloudflare. The page loads `executable/uba/track.js` (Hirist's own analytics to `audit-uba.hirist.com`), whose result no apply call carries. The 28 Nov reCAPTCHA pages through the residential proxy were Hirist's whole-page answer to an address, not a value an apply needs: met by the direct path it is a check (13.4).

**Which calls only read (14 Dec, from the Foundit spike: a GET there that looked like a check, `canJobApply`, sent two real applications).** The bundles show what the page does with each reply, not what Hirist's server does with the request, so "read-only" is proven only where the call cannot name a job or the page makes it on every visit:
- `GET /auth/validate`, `GET /auth/refresh`: no job in them; the page sends validate on every page load, signed in or out (hook `48774`, `a.Z.validate("validate")` in `pages/j/[jobslug]` and chunk `24588`). **Read-only.**
- `POST assessmentapi /login`: `{ userId, token, type }`, no job in it. **Read-only** as far as a job goes (it signs in to the screening service).
- `GET /job/check_apply`: names the job. The page never shows "applied" after it: `canApply` goes on to `jobApply`, whose own success is what shows the toast and moves to `/job/applied`; `JOB_ALREADY_APPLIED` reloads the job page. If it applied, every phone user's next `jobApply` would come back `JOB_ALREADY_APPLIED` and the page would reload instead of confirming, which is evidence it reads, **not proof**. And desktop never sends it. **Not used** by the direct path, and never probed.
- `GET assessmentapi /questionnaire`: names the job and the seeker; the page sends it on opening the screening page, before any answer, and with no questionnaire (`E01`) it goes on to `jobApply` itself. **Not proven**: treated as part of the apply (13.4).
- Our own record does not settle it either: the window's watch keeps only failures and writes, and the 28 Nov dry run (`hirist-dry-run.ts`, two screened jobs opened, nothing pressed) left no record of whether Hirist counted them. The owner can look on their own Hirist "Applied jobs" page; we make no call for it.

### 13.3 Verdict on the three tests
1. **A plain request we can read: passes.** Every step is JSON over Hirist's own two APIs (`gladiator.hirist.com`, `assessmentapi.hirist.com/v1`), built from the job id, the user's `seekerId` and the answers.
2. **Nothing computed by the page: passes.** No signature, hash, fingerprint or check token on any of the calls. `assessedOn` is the time. The only check token (`x-captcha-response`) belongs to reads the direct path never makes (the job details come from our own `Job` row).
3. **A session we legitimately hold: passes, after H1.** The user's own OTP sign-in leaves Hirist's cookies, sealed as today; the screening token is Hirist's own answer to `/auth/validate` with those cookies; renewal is the page's own `/auth/refresh` on a 406. Today's sealed sessions are on `.hirist.tech` and spent (13.1).

V1 (the live check from the worker, no page) waits for H1 and the owner's go (H2). The direct path is built only if V1 passes.

### 13.4 Design: direct first, the window when unsure (H3)
Mirrors naukri 13.19–13.21; the same governance, the same rules.

**Switch.** `HIRIST_DIRECT_APPLY=1`, off by default, on the worker that takes Hirist applies (with `ENABLE_HIRIST_APPLY=1`). Off: every Hirist apply is the window's (`hiristApply.ts`), nothing else changes.

**Components.**
- `sites/hiristDirect.ts HiristDirect`: opens the sealed jar (`siteStateKey(user, "hirist")`, `.hirist.com` cookies only) and the user's own proxy (`egressFor(user, "hirist")`, with `SIGNED_IN_PROXY_ROTATION_HIRIST` as the window), sends through `naukriDirect.ts call()` (CONNECT tunnel, Node `https`), records bytes as `ProxyWindow` site `hirist-direct`. Fixed headers: `Accept` and `Content-Type: application/json`, `Origin: https://www.hirist.com`, `Referer` the job's own page URL, `User-Agent` `HIRIST_DIRECT_UA`. No `x-vid`, no `ref`/`pref`/`refPool` (the page adds them only from a campaign URL). The test profile's mock is `/mock/hirist/api/*`, no jar, no proxy.
- The cookie helpers `mergeSetCookies`, `doubledNames`, `cookieHeader` move from `naukriDirect.ts` to `sites/directJar.ts`, taking the site's domains, so the fix for naukri 13.20's sign-out (one cookie per name, the browser's own domain and flags) is the same code for both.
- `sites/hiristScreening.ts`: `questionsOf(reply)` (the questionnaire to fields: Multi a checkbox list, Single and Yes/No a choice, Short and Long text, Numeric a number), `answerOf(field, value)` (index, indexes, `0`/`1`, text, number), with `identifier` mapped to our keys (`current_salary` → `current_ctc`, `expected_salary` → `expected_ctc`, `notice_period`, `location`, `skill`), so pay and notice come from the standing answers and are never drafted (CLAUDE.md).
- `runner.ts runHiristDirect`, beside `runNaukriDirect`, before the window run.

**Sequence** (after `runGate`, as the window's run):
1. Open the session. `GET /auth/validate`: 200 gives `seekerId` and the token; a 406 → `GET /auth/refresh` and validate again, the renewed cookies saved only when validate says signed in, the jar holds no name twice, and the browser has not saved meanwhile (naukri 13.20's rule).
2. `check('submit')`, then the `submit_attempt` event. Every call after this names the job, and any call not proven read-only (13.2) is treated as the apply itself: nothing naming a job goes before the gate. `check_apply` is never sent (desktop's page does not send it).
3. `POST assessmentapi /login`, `GET /questionnaire`. Questions → `resolveForm` (guess and send; sensitive keys never drafted; EEO never guessed) → `needs_input` when nothing answers (asked once, as the Naukri chat's questions are, after its apply).
4. A profile Hirist says is incomplete (the apply's refusal naming a missing field, read in V1) → not sent, with the window's own message ("finish your Hirist profile"), no window: it would stop at the same wizard.
5. With questions: `POST /questionResponse` with `profileUpdateCheckbox: 0` (we never write the user's Hirist profile), then `POST /job/assessment_complete`.
6. `POST /job/apply` with `{}`. 2xx → `submit` "… (sent directly)", an evidence event `data { path: "hirist_direct", ms, bytes, questions }`. `JOB_ALREADY_APPLIED` after our `submit_attempt` → sent.

**Retries, as the page.** A 406 renews and sends once more. An apply with no answer or a 502–504 → again after 2 s and 6 s ("already applied" confirms it). `/questionResponse` is never sent twice (Hirist may have taken it); the apply after it is.

**A check stops, never falls back.** A 403 with `FORBIDDEN`, or an HTML page where JSON was due, from any call: the run ends as the window's `challenge` does today (Hirist paused for the user, a new proxy address next time; never answered), code `check`. The window would only meet the same page on more data.

**Falls back to the window** (a `diagnostic` "Hirist direct: …; applying in the browser instead", `data { path: "hirist_direct", fallback: <code> }`):
- opening: `no_session`, `session_shape`, `proxy_kind`; the session: `signed_out` (validate 401), `renew_refused`, `renew_not_taken`, `renew_doubled`, `renew_save`;
- `hirist_down` (no answer through the retries);
- `round_zero` (`mediaResume`: the job wants a recording; the window then asks the user), `screening_kind` (a type not in the table), `screening_refused` (`/questionResponse` not 2xx);
- `apply_refused`, `apply_unclear` (the final reply); `error`.

**Mock and smoke.** `app/mock/hirist/api/[...path]` answers both APIs as 13.2 reads them, chosen by `?flow=`: `instant` (no screening), `screening` (all six types), `applied`, `profile` (`PROFESSIONAL_DATA_MISSING` with `missingFields`), `renew` (406, then refresh), `flaky` (a 504, then 200), `check` (403 `FORBIDDEN`), `refuse`. `scripts/hirist-direct-smoke.ts`: each flow, with nothing sent twice and no window opened; `hirist-apply-test` stays PASS.

**Weekly report.** `scripts/naukri-direct-report.ts` takes `--site hirist` (`data.path = "hirist_direct"`), the same tally: direct %, fallbacks by reason with ids, `ALARM` past 10%. The Hirist window records its own `ProxyWindow` (site `hirist`) so the two paths can be compared.

**Cloud workers (H4, later).** The direct path needs no screen and no browser: only the user's proxy. Today it would run on the screen worker, as Naukri's does, so the pace, the daily cap and the submit lock keep one owner. To run it on a plain cloud worker: those three become database locks, the direct path takes a queue of its own on screenless workers, and a fallback re-enqueues the run on `apply-site` for the screen worker. Same for Naukri.

**As built (14 Dec, H3 on the mock).** Where the code differs from the above:
- No `directJar.ts`: `naukriDirect.ts` is being changed by the Foundit work, so `hiristDirect.ts` keeps Hirist's own copies (`mergeSetCookiesFor`, `cookieHeaderFor`, `doubledNamesFor`, by host and `.hirist.com`, same rules) and reuses only `call`, `DirectUnsure` and `shapeOf`. Merge them into one later.
- `Referer` is `https://www.hirist.com/`, not the job page (the job page's URL needs its slug, which we do not keep).
- Step 4 is not special-cased: an incomplete profile is Hirist's refusal, `apply_refused`, and the window takes the run, until V1 shows the refusal's shape. `round_zero` is not detected yet (the listing we keep does not carry `mediaResume`): such a job reaches the questionnaire, and an unknown question type is `screening_kind`.
- Added codes: `screening_login` (the screening sign-in not 2xx), `screening_unread` (the questionnaire not 2xx), `too_many_questions` (more than the driver's `maxQuestions`).
- "Already applied" counts as sent after an earlier run's `submit_attempt`, after our own screening answers, or after this run sent the apply again (`applySends`).
- The mock Hirist is a job page and a screening page laid out as Hirist's (its widget's markup: radios with labels, notice-period pills, checkboxes, text areas, a number box, one Next; the profile wizard; a signed-out header) and both APIs behind them (`app/mock/hirist/route.ts` the job page, `[...path]` the screening page and `/gladiator/*`, `/assessment/v1/*`; `mock.ts`), in `urls.ts MOCK_PATHS`. The page's own script calls the APIs as Hirist's does (validate, detail, profile, then on Apply the screening sign-in and questions, the answers, done, apply; a 406 renews), so the direct path and the window both run on it, and a fallback goes on to the window as on Hirist. Flows: `instant`, `screening` (Yes/No, Numeric `current_salary`, Single `notice_period`), `ask` (the date of birth, never guessed), `kind` (a type 6: no control on the page either), `applied`, `profile` (refused; the page opens the wizard), `renew`, `flaky` (a 504 Hirist took, then "already applied"), `check`, `signedout`.
- Found by the mock page, fixed in the window driver (`hiristApply.ts numberFor`): Hirist's Numeric question is an `<input type="number">`, pay in lakhs up to 9999.99, that drops any other value; the driver typed the answer's text ("12 LPA", "1200000"), so Next stayed disabled. It now types the figure in lakhs for a pay question, else the answer's first number.
- The window's own `ProxyWindow` rows need no change: `browser.ts` records every proxied window under its site, `hirist` included.

**Open until V1** (H2): how the apply refuses an incomplete profile (the page checks it before, client-side); the sign-in cookie names on `hirist.com` and their lifetimes; whether `/job/apply` with `{}` is taken (the page sends `coverLetter` only when the profile has one); whether a `mediaResume` job refuses a plain apply; the questionnaire's live JSON against 13.2.

### 13.5 Data: per 1000 applies
- **Browser, measured:** none. Hirist has no `ProxyWindow` rows (its 14 real applies ran 28–29 Nov, before the first rows on 12 Dec, and none since the move), so the window's figure is estimated from what a window loads: the job page (24 kB gzipped) and its 40 scripts (608 kB gzipped), part of 1.48 MB gzipped of lazy chunks, the screening and applied pages (72 kB), and images, fonts, analytics and API JSON on top. K17's reader window measured 1.8 MB for six Hirist pages. **About 1.0–1.5 MB an apply, about 1.2 GB per 1000** (Naukri's measured window: 1.5 MB).
- **Direct, estimated:** a job with no screening is 4 calls (validate, login, questionnaire, apply; the questionnaire answers "none"); one with screening is 6 (validate, login, questionnaire, response, complete, apply) on two hosts. Each call today opens its own tunnel and TLS (`call()`), so 6–8 kB a call with handshake, cookies and reply: **about 30 kB with no screening, 45 kB with**; with the 28 Nov dry run's mix (2 of 3 jobs screened) **about 40 kB an apply, about 40 MB per 1000**, roughly 30× less. One kept-alive connection per host per run would bring it near 25 MB (a change to `call()` for both sites, measured on Naukri first).
- At $7/GB: about $0.28 against $8.40 per 1000.
- The first direct applies record their bytes (`ProxyWindow hirist-direct`); the Done line of H3 replaces these estimates.

### 13.6 Sources (14 Dec 2026)
- Signed out, nothing pressed: `www.hirist.com/j/software-development-engineer-backend-architecture-1676065` and the build's files on `js-static.hirist.com/production/30.0.5/_next/` (`_buildManifest.js`, `webpack-8607de1c0249d514.js`, `pages/_app-23d8660377733d49.js`, `pages/j/[jobslug]-0d79f319256c57c3.js`, `pages/job/[jobId]/screening-b090214dbbf7f5b2.js`, `pages/job/[jobId]/review-apply-75e7dfd82bdc44ab.js`, chunks `19921-9ed57361815eb1e4`, `9737-9fc5f837bcef6968`, `2958.be9bb87cf94cc407`, `82385-f3e0045858b5e8ac`). Three signed-out GETs: `www.hirist.tech/` (301), `gladiator.hirist.tech/job/search` (404), `gladiator.hirist.com/auth/validate` (401).
- Our database, counts and statuses only: `ProxyWindow` (no Hirist rows), Hirist `Application` events (14 sent 28–29 Nov, every confirmation the applied page), `ReaderRun`, `SiteConnection`.
