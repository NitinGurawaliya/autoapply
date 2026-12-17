# Instahyre: can an apply be sent as Instahyre's own request?

Status: research only, 15 Dec 2026. Nothing is built. Why: jobsinblr.in's city hubs list jobs "via instahyre", and the
owner asked whether Instahyre can be applied to like Naukri, Hirist and Foundit (the site's own request, no browser;
docs/naukri/TDD.md 13.18–13.21, docs/foundit/TDD.md 13). How it was read: plain signed-out requests from this laptop
(the home page, `/login/`, `/candidates/register/`, a Bangalore hub, one job page, the public job search API) and the
site's own JS bundles on `static.instahyre.com`. No account was signed in to, no password was typed, and no apply,
"Not interested" or questionnaire call was made.

## 1. Goals and non-goals

Goals: answer five questions with evidence. How a candidate signs in, and whether our OTP connect fits. What Apply
sends. What can come up around an apply (questions, notes, profile steps). Which jobs Instahyre takes itself and which
it sends to a company site. Bytes per apply, direct and in a browser. Then a verdict.

Non-goals: building a connect, a reader or an adapter. Applying on Instahyre. Reading the signed-in candidate pages,
which need an account.

## 2. Facts the design rests on (read 15 Dec)

**2.1 The site.** www.instahyre.com is a Django app (a `csrftoken` cookie with a one-year life, a
`csrfmiddlewaretoken` in every form) with an AngularJS 1.2 front end (`ng-app="auctioned"`). Its API lives under
`/api/v1` (`API_PREFIX="/api/v1"` in `output.173f6d0d79ae.js`).

**2.2 Bot protection.** Cloudflare is in front (`Server: cloudflare`, `CF-RAY`, Rocket Loader), but no bot check was
seen:
- no `__cf_bm` or `cf_clearance` cookie on any page or API reply;
- no Turnstile, and no Akamai;
- plain `curl` got 200 on every page and on `/api/v1/candidate_opportunities/job_search`.

reCAPTCHA Enterprise (site key `6Ldk700g…`) is rendered only inside the anonymous "contact us" modal
(`anonContactModalCtrl`, `output.d97e111aecb7.js`). On `/login/` and `/candidates/register/` it sits in that modal
(the `recaptcha_element` comes after `ng-controller="anonContactModalCtrl"`), not in the sign-in or sign-up form.

Instahyre's own limits answer 429, and the shared HTTP interceptor (`catchAllInterceptor`, `output.173f6d0d79ae.js`)
reads three kinds:
- `search_limit`: a search-limit modal;
- `protection_activated`: an "abuse limit" modal (`SHOW_ABUSE_LIMIT_MODAL`);
- `Retry-After`.

A 401 with `logged_out` sends the page to `/login/`.

**2.3 The public job data (signed out).**
- `GET /api/v1/candidate_opportunities/job_search?limit=35&offset=N` returns JSON, 35 jobs a page.
  - 15 Dec: `total_count` 109,604 in India, Bangalore 37,154.
  - Offset plus limit must stay at or under 10,000 (Elasticsearch's window; the API says so in its error).
- `GET /api/v1/candidate_opportunities/job_search/<id>` returns one job, 593 bytes compressed.
- Each job carries `id`, `title`, `employer{company_name, …}`, `locations`, `keywords`, `public_url`, `is_sourced`,
  `interview_status`, `reviewed_at`, `score`.
- Job pages are `/job-<id>-<slug>/`. Each embeds `<script type="application/json" id="initial-brand-page">` with
  `public_job` (description HTML, `workex_min`, `workex_max`, `is_sourced`, `is_active`, recruiter name).

## 3. The five answers

### 3.1 How a candidate signs in, and whether our OTP connect fits

The sign-in page's own form (`/login/`, `loginCtrl` in `output.60b660f60fd9.js`) offers:
- **email and password**: `POST /api/v1/users/user_login` with `{email, password}`;
- **Sign in with Google**: `/login/google-oauth2/`;
- **Sign in with LinkedIn**: `/login/linkedin-oauth2/`;
- **Sign in with SSO**: for employers;
- **Forgot password?**: `/reset_password/`.

There is **no mobile plus code sign-in**. Sign-up (`candidateRegisterCtrl`, `output.d679afc18826.js`) asks for name
and email only, then onboarding (`/candidate/onboard/`: resume, job preferences, work experience, privacy).
`/api/v1/users/otp_verification/generate_otp` exists, but only the error interceptor names it. It is a phone check
inside the signed-in app, not a sign-in.

**Fit:** our OTP connect (K8b: the agent types the user's number and the texted code) does not fit, and the agent never
types a password. **The streamed sign-in fits, and is already allowed and built** (K8, ARCHITECTURE §6.20, owner 23
Nov, "the myjobb way"):
- The user signs in themselves on the site's own page in our Chrome, streamed to their phone.
- "The password and OTP pass through our stream as the user's keystrokes": never typed by us, stored, logged, recorded
  or screenshotted.

For Instahyre the user taps "Sign in with Google" (or LinkedIn, or types their email and password) in the streamed
`/login/`, and finishes Google's own steps there: account, password, the phone prompt. Then we seal Instahyre's cookies.

**Measured 15 Dec (signed out, one redirect read, nothing signed in):**
- `sessionid` is `HttpOnly`, `Secure`, 60 days (`Max-Age=5184000`), so no script on our site can read it.
- `/login/google-oauth2/` redirects to Google's `/o/oauth2/auth` with `redirect_uri=https://www.instahyre.com/complete/google-oauth2/`,
  `response_type=code`, `scope=openid email profile` and a `state`. It has no `code_challenge` (no PKCE) and no nonce. The
  `state` is held in the `sessionid` that Instahyre set on that same first request.

**Cheap variant, no stream (option P, untested):**
1. Our worker opens `/login/google-oauth2/` with the user's proxy and keeps its cookies. It sends the user only Google's address.
2. The user opens it on their own phone, where they are already signed in to Google, and taps their account.
3. Google sends their browser to `instahyre.com/complete/google-oauth2/?code=…&state=…`. Their browser has no matching
   session, so Instahyre refuses it and the code is not spent. The address bar holds the link.
4. The user pastes that link into our app. Our worker replays it with the cookies from step 1. Instahyre sets a
   signed-in `sessionid` in the worker's jar, and we seal it.
- It costs a few KB, not a stream, and Google's password never touches us.
- Open: whether Instahyre's callback accepts a replay from another IP (V0b), whether the copy-and-paste is too much for
  users, and whether an installed Instahyre app opens the link instead.
- It is a new way to connect, with a login code in a pasted link, so it needs the owner's yes.

Catches:
- **Google may refuse an automated Chrome** ("This browser or app may not be secure"). Whether our stealthy Chrome
  through the user's proxy gets through is V0 in 6. If Google refuses, Google-only users cannot connect. Email and
  password users still can, and a Google user can set an Instahyre password with "Forgot password?" first.
- **Only `instahyre.com` cookies are sealed.** The Google session the sign-in leaves in that window is thrown away
  with the window, never saved.
- **It cannot run in the user's own browser.** A sign-in there sets cookies on `instahyre.com` in the user's browser,
  which our site cannot read. With no extension (owner, 23 Nov), the sign-in must happen in a browser we run.

The session after sign-in is Django's cookie, `sessionid`, alongside `csrftoken`. Its life is Django's setting, two
weeks by default; it is unmeasured here (V1 in 6). No token refresh exists for us to call.

### 3.2 What Apply sends

Read from `output.0d5d08371927.js` (job pages) and `output.63a78da8601e.js` (the job list on hubs and search). Both
hold the same apply controller. The service is `candidateMatchingService` in `output.173f6d0d79ae.js`.

- **The apply:** `POST /api/v1/candidate_opportunities/candidate_matching/apply/`
  - Body: `{"job_id": <id>, "is_interested": true, "is_activity_page_job": <bool>}`.
  - Headers: `Content-Type: application/json;` (`$httpProvider.defaults.headers.post`), and `X-CSRFToken` set to the
    `csrftoken` cookie (`xsrfHeaderName` / `xsrfCookieName`).
  - Auth: the session cookies. Django's CSRF check over HTTPS also wants a same-site `Referer`.
  - **Nothing in the request is made by the page:** no reCAPTCHA token, no signature, no fingerprint.
- **Reply on success:** `{opp_id, applied_on, is_visible_on_list_page, instascreen?}`. The page sets
  `interview_status = ACCEPTED` and shows "Application sent to <company>!".
- **Reply on refusal:** `{error: "<text>"}` plus field errors (`appendFieldErrors`).
- **The same endpoint also sends these. Every call to it is a send:**
  - `is_interested: false`: "Not interested". It declines the job, `interview_status = DECLINED`.
  - `submitChoiceNonMatching`: `{job_id, is_interested: true, is_non_matching_application: true}`. Instahyre's
    "apply anyway" for a job it did not match to the user.
- **Other names to treat as sends until proven otherwise** (the Foundit `canJobApply` lesson, docs/foundit/TDD.md
  13.7):
  - `POST /api/v1/external_jobs/sourced_job_apply/apply/` and `…/dismiss/`;
  - `POST /api/v1/questionnaires/answer`;
  - `GET …/candidate_matching/<id>/instamatch`: named like a read, but nothing here proves it is one;
  - `fetch_filter_counts`.
- **Nothing is asked before the apply.** The page sends the apply first. Every popup comes after:
  - InstaScreen (3.3);
  - the "are you actively looking?" check (`SHOW_ACTIVE_CHECK_MODAL`, the candidate's job-search status);
  - the "follow us" and "go premium" upsells.

### 3.3 Screening questions, cover notes and profile steps

- **InstaScreen questionnaires.** An employer can attach questions to a job. The apply's reply then carries
  `instascreen` (`data.instascreen`), and the page opens `SHOW_INSTASCREEN_MODAL` with it plus `job_id` and
  `candidate_id`.
  - Instahyre describes InstaScreen as "Automatically screen-out candidates based on their responses"
    (`QUESTIONNAIRES` in `output.173f6d0d79ae.js`). So the application is already sent, and the answers decide
    whether the employer sees it.
  - Answers go to `POST /api/v1/questionnaires/answer`. Its upload limit is 100 MB (the interceptor's 413 message),
    so an answer can carry a file, perhaps a video.
  - The modal's code and the payload's shape are only in the signed-in bundle, which was not read. Open: V2 in 6.
- **Cover note:** none. The apply body has no free text.
- **Profile completeness:** no gate shows in the apply code. It lives in sign-up onboarding (`ONBOARDING_STEPS`:
  resume upload, job preferences, work experience, privacy settings). A user who never finished it may get
  `{error}` back. The text of that error is unread.
- **Abuse limits** (2.2): many applies in a short time may answer 429 `protection_activated`.

### 3.4 Instahyre's own apply, or a company site

Every job carries **`is_sourced`**, in the search API, in `/job_search/<id>` and in the job page's `public_job`.
- **`is_sourced: false`:** Instahyre's own apply. The employer recruits on Instahyre, and the apply is 3.2's call.
- **`is_sourced: true`:** a job Instahyre copied from elsewhere, with `sourced_apply_url`.
  - Its Apply opens that address in a new tab and posts `external_jobs/sourced_job_apply/apply/ {job_id}`. That post
    only records the click.
  - The toast says "Please apply on the company website", and signed-out users are sent to sign up first
    (`signupFromSourcedJob`).
  - For us, such a job is the company's own form: one of our ATS boards when `sourced_apply_url` is one.
- **15 Dec:** 140 jobs read at four offsets of the signed-out search, plus the Bangalore hub's 20. All had
  `is_sourced: false`. Sourced jobs seem to show only to signed-in users or in other lists (unmeasured).
- **jobsinblr:** a jobsinblr record "via instahyre" links to `instahyre.com/job-<id>-…`. Its id gives
  `/job_search/<id>` (593 B, signed out, no proxy of the user's needed), which says `is_sourced` and whether the job
  is open. This is the same pattern as Foundit's `founditTakesApply` (`src/modules/jobs/fetchers/jobsinblrFoundit.ts`).

### 3.5 Bytes per apply, and the verdict

| Path | Per apply | Per 1,000 | At $7/GB |
|---|---|---|---|
| Direct | apply POST about 0.5 KB, reply about 0.5–1 KB, TLS through the proxy about 6–10 KB; an InstaScreen answer adds a few KB (more with a file) = **about 8–15 KB** | **about 8–15 MB** | about $0.10 |
| Browser window | job page 28 KB, its scripts 472 KB (both compressed, measured 15 Dec), plus 9 CSS files, fonts and about 62 images, plus the signed-in calls = **about 0.8–1.5 MB** | **about 0.8–1.5 GB** | $6–10 |

**Verdict (corrected 15 Dec, see 3.1): feasible. Connect by the streamed sign-in, then apply directly.**
The paragraph below was the first reading, before K8's decision was checked. It is kept as history.

**First reading: direct apply is technically feasible, but blocked on sign-in.**
- **The direct call itself is the simplest of the four sites:**
  - one JSON POST, cookies plus a CSRF header copied from a cookie;
  - no signature, no reCAPTCHA, no bot cookie, no refresh;
  - nothing asked before the send.
- **The blocker is the connect.** Instahyre has no mobile plus code sign-in, only email and password, Google,
  LinkedIn or SSO. Our rule allows the agent to type only a number and a texted code, never a password. So Instahyre
  needs the owner's decision (6, Q1) before anything is built.
- **If the owner says yes:**
  - the connect is the user's own sign-in on Instahyre's page, streamed to them, and the sealed `sessionid`;
  - the apply is direct, with the browser as fallback only for InstaScreen until V2 reads its shape.
- **If not:** Instahyre is not feasible for us. Sourced jobs can still go to their company forms.

### 3.6 How many Instahyre jobs jobsinblr has (counted 15 Dec, read-only)

jobsinblr's 25 city hubs, 77,518 jobs tagged with a source (`via`), 0 failed pages:

| via | all | last 7 days | last 2 days |
|---|---|---|---|
| foundit | 50,563 | 28,694 | 5,958 |
| naukri | 20,358 | 10,720 | 3,930 |
| **instahyre** | **3,875** | **3,063** | **2,197** |
| iimjobs | 1,521 | 763 | 161 |
| hirist (built) | 1,201 | 525 | 16 |

- Instahyre is about 5% of the tagged jobs, 3 times Hirist's, and its jobs are new (2,197 in two days).
- Of the 3,088 Instahyre jobs from the last 7 days, only about 760 sit on our tracks (software 362, ml_ai 120, devops 96,
  security 89, solutions 72). The other 2,035 have no track (sales, operations, hotels and the like). Hirist's 526 are
  mostly on our tracks.
- Each record's apply link is the job's `instahyre.com/job-<id>-…` page (39 of 40 sampled; the other had none).
- **Not measured:** how many are Instahyre's own apply (`is_sourced: false`). The lookup (`/job_search/<id>`) was
  answered 429 after about 45 requests in a minute (`Retry-After: 31`, Cloudflare). The page itself answered 403
  during it. So Instahyre rate-limits signed-out reads quickly. Any reader must pace itself (a few requests a second
  at most, behind the shared reader's proxy) and handle 429 with the `Retry-After` it sends.

## 4. Architecture, if Q1 is yes (sketch, not built)

- **`sites/instahyre.ts`:** a connect driver in `sites/drivers.ts`. The streamed window opens `/login/`, the user
  signs in, and `confirmSignedIn` is a signed-in read. Which read is open: V1 in 6. The `sessionid` and `csrftoken`
  are sealed as the other sites' jars are. Nothing on the login page is stored, logged or screenshotted.
- **`sites/instahyreDirect.ts`:**
  1. after `runGate` and `check('submit')`, write `submit_attempt`;
  2. POST `candidate_matching/apply/` through the user's proxy, with the window's `User-Agent`, `X-CSRFToken` and a
     job-page `Referer`.
  - A reply with `opp_id` and `applied_on` is sent.
  - `instascreen` present: questions go through `resolveForm` (guess and send) once V2 knows the shape. Until then the
    run ends `submitted` with a "needs you" note, because the application went out before the questions.
- **Never sent by us:** `is_interested: false`, `is_non_matching_application`, `sourced_job_apply/*`. A sourced job
  goes to its company form through the board adapters, or is not stored.
- **Falls back or ends:**
  - 401 `logged_out` is `needs_signin`;
  - 403 (CSRF) or HTML instead of JSON falls back or ends unsent;
  - 429 `protection_activated` ends `blocked` and pauses that user's Instahyre applies;
  - `{error}` ends with the text as the reason.
- **Reader:** the signed-out `job_search` API through the shared reader's own proxy, or jobsinblr's records checked by
  `/job_search/<id>`. Neither touches a user's account.

## 5. Risks

- **Terms:** Instahyre's terms forbid automated collection (docs/boards/TDD.md item 19). The same holds for Naukri and
  Foundit, which the owner chose to do anyway.
- **Password exposure:** in option (a) the user types a password into a browser we run.
- **Google sign-in** may refuse our Chrome outright, so Google-only users could not connect.
- **InstaScreen screens people out by their answers.** Answering late or wrongly may cost the application, though it
  is already sent.
- **Abuse limits:** `protection_activated` may follow fast applies. Pace per user (one apply per 30–60 s) until
  measured.

## 6. Open questions and checks (each needs the owner's go)

- **Q1 (owner):** ~~may a user sign in with their own password or Google on Instahyre's page streamed from our
  browser?~~ Already yes: ARCHITECTURE §6.20 (23 Nov) allows the user's own keystrokes on a streamed sign-in page.
  What is left is the owner's go to build Instahyre at all.
- **V0 (no account needed beyond the tester's own):** open Instahyre's `/login/` in the streamed stealthy Chrome
  through a proxy. Press "Sign in with Google" and see whether Google shows its account page or the "not secure"
  refusal. The tester signs in themselves; nothing is stored.
- **V1 (after Q1, on an account the owner names, signed in by its owner):** from the worker with the sealed jar
  through the user's proxy, no page. Run reads only: a signed-in read the page itself makes, for example
  `/api/v1/candidate_opportunities/job_search/<id>`, whose `interview_status` and `reviewed_at` should then show
  "already applied". Measure the `sessionid` life. Never call the apply endpoint or any name in the 3.2 send list.
- **V2:** the InstaScreen payload and the `questionnaires/answer` body, read from the signed-in bundle. Read the
  bundle, never answer.
- **V3:** one real apply on a job the owner names, after a swipe and `check('submit')`, as Foundit's F6.

## 7. Tasks

[TASKS.md](TASKS.md): I1 (this research). I2–I4 (connect and V1, the direct adapter with its mock and smoke, one real
apply) are proposed only and wait on Q1.

## 12. Sources

- Pages, signed out, 15 Dec: `https://www.instahyre.com/`, `/login/`, `/candidates/register/`, `/jobs-in-bangalore/`,
  `/job-404713-software-development-engineer-in-test-at-stockx-bangalore/`, `/robots.txt`.
- Signed-out API: `/api/v1/candidate_opportunities/job_search?limit=35&offset={0,350,1000,5000,20000}` and
  `/job_search/404713`.
- Bundles on `https://static.instahyre.com/js/`:
  - `output.173f6d0d79ae.js`: `API_PATHS`, `candidateMatchingService`, `sourcedJobApplyService`, CSRF config, the
    429/401 interceptor, `QUESTIONNAIRES`, `ONBOARDING_STEPS`;
  - `output.0d5d08371927.js`: the job page's `submitChoice`, `submitChoiceNonMatching`, `recordSourcedApply`, the
    InstaScreen hand-off;
  - `output.63a78da8601e.js`: the hub list, with the same apply controller;
  - `output.60b660f60fd9.js`: `loginCtrl`, `user_login`;
  - `output.d679afc18826.js`: `candidateRegisterCtrl`;
  - `output.d97e111aecb7.js`: `anonContactModalCtrl` with reCAPTCHA Enterprise.
