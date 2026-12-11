# Resume first, sign in at the first Apply — technical design (Phase D: D0 for D5)

Version 1, 12 Dec 2026. Owner, 12 Dec: `design/journey.html` is the spec for the whole app; its Onboarding section starts with the resume, not an account, and asks for the WhatsApp number only at the first Apply. Owner, 5 Dec: the WhatsApp number is the account (ARCHITECTURE §6.26 Y10, Y11). This is the design D5 builds. ARCHITECTURE stays the source of truth: D5 copies the decisions here into the sections listed in §4.14 when it lands.

The flow, as the prototype draws it: signed out, the visitor uploads a resume ("No account yet. Your WhatsApp number, only when you send." / "Not signed in within a day? I delete the file."), sees it read ("This is you?"), sees today's count and swipes. The first right swipe opens a sheet with two questions (notice period: Now, 30, 60, 90 days; expected pay, ₹ lakh a year), then the WhatsApp sign-in (number, 6-digit code). On the code, the guest's resume, profile, answers and swipes belong to the account (new or existing), and the swiped job's application is queued.

---

## 1. Goals and non-goals

Goals:
1. A signed-out visitor can upload a resume, correct the read, and see and swipe today's matches with no account.
2. The first right swipe asks notice period and expected pay, then signs in by a WhatsApp code; the swiped job is then applied to with every rule of §6.4 and §7 unchanged.
3. Signing in with a number nobody holds makes the guest the account. Signing in with a number that has an account moves the guest's resume, answers and swipes into it.
4. A guest who does not sign in within 24 hours of the upload is deleted: the resume bytes, the profile, the answers, the swipes, every row that names them.
5. Guest uploads and the matching they cause are rate-limited per address and in total, so a signed-out page cannot run up the model bill.
6. No resume text, number, email or name in a log line, event or thrown error.

Non-goals:
- No guest applications. A guest never has an `Application`, never reaches the queue, never opens a browser.
- No guest Account, Applications, Pro, search filters or WhatsApp linking: those stay behind a sign-in.
- Share links (Phase U) keep today's path (sign in, then the job). Sending a share link's Apply into the guest flow is a later change.
- Google sign-in is not offered in the sheet (the number is the account), except the "Signed up with Google before?" line while `GOOGLE_SIGNIN_UNTIL` is ahead (§4.6).
- The chat onboarding (Y14) is unchanged; "Or send it on WhatsApp" on the upload screen keeps linking to it.

---

## 2. Facts the design rests on (the code, 12 Dec)

1. Every onboarding page redirects a signed-out request to `/sign-in`: `src/app/onboarding/resume/page.tsx:12`, `questions/page.tsx:19`, `confirm/page.tsx:22`. `src/proxy.ts` sends any signed-out path other than `/`, `/sign-in` and the public pages to `/sign-in`.
2. Everything that reads a resume or builds a feed is keyed by `userId`: `ingestResume(userId, bytes, opts)` (`modules/profile`), `rankedFeed(userId, …)` (`modules/jobs/match.ts:893`), `warmUser(userId)` (`modules/jobs/warm.ts:47`), the resume key `resumes/{userId}/resume.pdf` (`lib/storage.ts`, §9), `Answer`, `Swipe`, `DailySet`, `CandidateBrief`, `JobJudgement` (by profile id), `FeedGap`, `FeedScan`.
3. `deleteAccount(userId)` (`modules/account/index.ts:47`) already removes a user and every row with no foreign key to them (gaps, scans, judgements, WhatsApp rows, rate events, files via `storage.deleteForUser`).
4. Phone sign-in exists (§6.26 Y11): `POST /api/auth/phone/start {phone}` sends the code (limits `phone_codes_per_number`, `phone_codes_per_ip_per_hour`, `phone_signin_countries`), `POST /api/auth/phone/verify {phone, code}` returns the linked user or makes a `phone_web` user (`userForVerifiedPhone`), then `lib/phone-session.ts createSession` writes the Auth.js `Session` row and cookie. Behind `PHONE_SIGNIN=1`.
5. A phone-made user has a placeholder email (`lib/placeholder-email.ts`, `users.wingman.invalid`); `profile_email_missing` blocks a run whose `Profile.email` is empty or a placeholder.
6. A resume read costs one model call (`parseResume.ts`, `callJson` with a `cacheKey` from the text, so the same text twice costs one call). A feed's verdicts cost strong-model calls in batches (`modules/jobs/fit.ts:236`); `prescan` reads forms for gaps (worker). Today the upload route limits one user to 10 uploads an hour (`resume:${userId}`, `lib/rate-limit.ts`).
7. `warmFeeds` (`modules/jobs/warm.ts:19`) warms every user with a recent `Swipe`, `Application` or `Profile` update: a guest would be warmed by it unless excluded.
8. The IP is read from `x-forwarded-for` and hashed with `addressKey` (`modules/whatsapp/phone-code.ts:83`) for the phone-code limits.
9. Today's onboarding writes the standing keys `current_ctc expected_ctc notice_period employment_type preferred_location citizenship accept_acknowledgements` on the confirm screen (§6.1 step 2); only expected CTC is typed, the rest are defaults from the resume.

---

## 3. Options and decision

**Where the guest's data lives.**

- (a) **A `GuestSession` row with the parsed profile as JSON, the resume under `guests/{id}/`.** Nothing guest-shaped touches `User`. But every reader in fact 2 takes a `userId`: the feed, the brief, the verdicts and the daily set would each need a second path for a guest, and the move at sign-in would copy JSON into every table. Two code paths for the riskiest screen.
- (b) **A real `User` row, `createdVia = "guest"`, signed in by an Auth.js session.** Every reader works unchanged. But `auth()` would then call the guest signed in: every page and API route that only checks `getCurrentUser()` (applications, swipes, account, billing, WhatsApp) would serve a guest, and each would need a guard. One forgotten guard and a guest applies with no number.
- (c) **A real `User` row, `createdVia = "guest"`, reached only through its own cookie.** The guest is a `User` so fact 2's readers work unchanged, but the cookie is not an Auth.js session: `auth()` and `getCurrentUser()` return null for a guest, so every existing route stays closed to them with no change. Only the guest routes (§6) and three pages read the guest cookie, through one function.

**Decision: (c).** It reuses every reader and the deletion (fact 3), and it fails closed: a route nobody updated still says "unauthorized" to a guest.

**At sign-in, new number:** the guest becomes the account in place (no row moves; `createdVia` → `phone_web`, the `WhatsAppLink` is made). **Existing number:** the guest's data moves into that account (§4.6), then the guest is deleted.

---

## 4. Architecture

### 4.1 Components

| Piece | Where | Does |
|---|---|---|
| Guest cookie and lookup | `src/lib/guest.ts` (new) | `wm_guest` cookie: make, read, clear; `currentGuest()` → `{ userId, sessionId, pendingJobId }` or null. Web only; never imported by the worker. |
| Guest module | `src/modules/guest` (new; `index.ts`, `store.ts`, `claim.ts`, `sweep.ts`, `limits.ts`) | Make a guest, the upload limits, claim into a user (§4.6), the 24 h sweep. Imported by web routes and the worker; never imports `apply`. |
| Guest routes | `src/app/api/guest/*` (new) | Upload, fix the profile, swipe, the two answers (§6). |
| Phone verify | `src/app/api/auth/phone/verify/route.ts` | After a good code: claim the guest if the request has a guest cookie, then the pending right swipe. |
| Pages | `src/app/onboarding/resume`, `confirm`, `src/app/(app)/feed` | Accept a guest as well as a user (one `viewer()` helper). |
| Sheet | `src/components/patterns/first-apply-sheet.tsx` (new) | The two questions, then `phone-code-form.tsx` in the sheet (D5's UI, from `design/journey.html`). |
| Worker | `src/worker/handlers/guest.ts` (new) | `guest-warm` (build the guest's first feed) and `guest-sweep` (hourly deletion). |
| Proxy | `src/proxy.ts` | Lets a signed-out request reach `/onboarding/resume`, and `/onboarding/confirm` and `/feed` with a guest cookie, behind the flag. |

### 4.2 Queues (pg-boss)

- `guest-warm` `{ userId }`, `singletonKey` the user id, `retryLimit` 1, `expireInSeconds` 300. Enqueued by the guest upload. Runs `warmUser(userId)` with the guest caps (§4.8): the brief, the verdicts for at most `guest_fit_jobs` jobs, today's set. No `prescan` for a guest.
- `guest-sweep` `{}`, scheduled `*/30 * * * *` UTC (`worker/schedule.ts`), `missed: "once"`. Deletes guests past their expiry (§4.7).
- At claim (§4.6) the normal `prescan` is enqueued for the account, as the signed-in upload does today.
- Payloads carry ids only, never a name, number or text.

### 4.3 Data model (Prisma additions)

Migration `20261212000000_guest`, additive, written by hand, applied with `prisma migrate deploy` only (never `migrate dev`/`diff` against Neon).

```prisma
model GuestSession {
  id           String    @id @default(cuid())
  tokenHash    String    @unique          // sha256 of the cookie's 32 random bytes; the token itself is never stored
  userId       String    @unique          // the guest User
  addressKey   String?                    // addressKey(ip) at creation, for the per-address limits; never the address
  pendingJobId String?                    // the job whose right swipe opened the sheet
  expiresAt    DateTime                   // createdAt + 24 h; never extended
  createdAt    DateTime  @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@index([expiresAt])
}
```

`User`: `createdVia` gains the value `guest` (a string today; no enum change); the relation field `guestSession GuestSession?`. The guest `User.email` is a placeholder (`lib/placeholder-email.ts`), as a phone-made user's.

Nothing else changes: the guest's `Profile`, `Answer`, `Swipe`, `DailySet`, `CandidateBrief`, `FileBlob` are ordinary rows of the guest user.

### 4.4 Guest state machine

```
(none) --upload ok--> guest --fix/answers/swipes--> guest
guest --right swipe--> guest + pendingJobId --two answers + code ok--> claimed (row gone; user signed in)
guest --expiresAt passed (sweep) or "Start over"--> deleted
guest --cookie lost--> orphan --expiresAt passed--> deleted
```

- No row exists before a resume is accepted: a visitor who only opens the upload page costs nothing and leaves nothing.
- A failed read (not a PDF, no text, model refused) leaves no guest: the user made for it is deleted at once and the bytes are not kept.
- A second upload by the same guest replaces the resume (today's replace rules, §9) within the upload limits.
- A request with both a signed-in session and a guest cookie is the signed-in user; the guest cookie is ignored there and cleared at the next guest route.

### 4.5 Sequence: upload, read, matches (signed out)

1. `GET /onboarding/resume` signed out: the proxy lets it through with the flag on. The page shows the upload with the two promises.
2. `POST /api/guest/resume` (multipart, the same checks as `/api/profile/resume`: `%PDF`, at most 5 MB). Limits first (§4.8), counted only for a real PDF. Then, in one step: make the guest `User` (`createdVia guest`, placeholder email), `ingestResume(guestId, bytes, { emailLater: true })` (stores `resumes/{guestId}/resume.pdf` through `lib/storage.ts`, seeds the `source=resume` answers), make `GuestSession` (`expiresAt` now + 24 h), set the cookie. A failed read deletes the just-made user (`deleteGuest`) and answers 422 as today.
3. Enqueue `guest-warm`. Answer `{ ok, next: "/onboarding/confirm" }`.
4. `/onboarding/confirm` for a guest: "This is you?" (four rows). Fix saves through `PUT /api/guest/profile` (the same Zod schema as `PUT /api/profile`). No standing questions here: they move to the sheet (§4.6). A resume with no email asks for it here (the run rule `profile_email_missing` would block the first application otherwise).
5. "Start swiping" → the count (`daily-reveal`) → `/feed` as a guest: the feed reads the guest's `DailySet` built by `guest-warm`; a page load never calls the model. While the set is not built the reveal waits (its loading state), up to 20 s, then shows what `rankedFeed` has without verdicts (the feed's existing degraded mode).
6. Left swipe: `POST /api/guest/swipes {jobId, direction: "left"}` writes a `Swipe` for the guest. Undo works as today.

### 4.6 Sequence: the first right swipe, sign-in and the move

1. Right swipe: `POST /api/guest/swipes {jobId, direction: "right"}` writes no swipe and no application; it sets `GuestSession.pendingJobId` and answers `{ needsSignIn: true }`. The card stays on top (as the paywall does) and the sheet opens about that job.
2. Sheet, step 1: notice period (Now, 30, 60, 90 days) and expected pay (₹ lakh a year). `PUT /api/guest/answers` writes `notice_period` and `expected_ctc` as the guest's answers, `source=user`, plus the defaults today's confirm writes (`current_ctc` `0` and notice `Immediate` under a year of experience, `employment_type`, `preferred_location`, `citizenship` from the resume's country). `accept_acknowledgements` is written only from its own line on this step (decision 3 in §11).
3. Sheet, step 2: the number. `POST /api/auth/phone/start` unchanged (purpose `signin`, its limits).
4. The code: `POST /api/auth/phone/verify` checks it as today. Then, when the request carries a valid guest cookie, `claimGuest(guest, phone)` in one transaction under `pg_advisory_xact_lock(hashtext('guest-claim:' || phoneKey))`:
   - **Nobody holds the number:** the guest is the account. `User.createdVia` → `phone_web`; `WhatsAppLink` made as `createPhoneUser` does (`source phone_code`, `consentAt` now); a number in `WHATSAPP_TEST_NUMBERS` sets `Profile.isTest = true` (`phoneUserIsTest`); `GuestSession` deleted. No row moves.
   - **The number has an account (`target`):** the guest moves into it:
     - Resume: the guest's bytes go through `ingestResume(target, bytes)` with today's replace rules (§9: the person's details stay, skills, roles, education, title, years and text from the new resume). The parse is a cache hit (same text). Decision 4 in §11.
     - Answers: the two typed in the sheet overwrite the target's (they are the user's newest own words). The guest's `source=resume` and default answers are written only where the target has no answer for that key. A target's `source=user` answer is never replaced by anything but the sheet's two.
     - Profile fixes made on "This is you?" carry over through the replace (they are in the guest's profile, which the replace reads as the new resume's).
     - Swipes: the guest's left swipes are copied where the target has no swipe for that job.
     - Then `deleteGuest(guestId)` (§4.7), outside the transaction, after commit.
   - A target that is mid-deletion or a test profile while the guest is not (or the reverse): the claim refuses with `account_unavailable`, the guest stays, and the sheet says so in a sentence.
5. `createSession(userId)`, the guest cookie cleared, the normal `prescan` enqueued.
6. The pending job: `swipeRight(userId, pendingJobId)` exactly as `/api/swipes` calls it, so every rule holds: the daily cap, the free allowance (`free_plan_daily_limit` opens the paywall instead), min score, duplicates (the target already applied there: "Already sent" and the feed), the company guard, a closed job. The verify response gains `{ next, applicationId? }`: the feed with the card in progress, or the paywall, or the rule's sentence (`lib/explain.ts`).
7. "Signed up with Google before?" (only while `GOOGLE_SIGNIN_UNTIL` is ahead): Google sign-in with the guest cookie kept; on return the Auth.js `signIn` callback runs the same claim with `target` the Google user (the existing-account branch), then `/add-number`.

### 4.7 Deletion after 24 hours

- `expiresAt` is set once, at the upload, to 24 h later, and never extended: the promise on the upload screen is "within a day", not "a day after your last swipe".
- `guest-sweep` (every 30 minutes) selects `User` where `createdVia = 'guest'` and (its `GuestSession.expiresAt < now()` or it has no `GuestSession` and `createdAt < now() - 24 h`), 200 at a time, and calls `deleteGuest` for each.
- `deleteGuest(userId)` refuses unless `createdVia = 'guest'` (a claimed user can never be swept), then calls `deleteAccount(userId)` (fact 3): `FileBlob` through `storage.deleteForUser`, `JobJudgement`, `FeedGap`, `FeedScan`, `RateEvent` keys ending in the id, the user and its cascades (`Profile`, `Answer`, `Swipe`, `DailySet`, `CandidateBrief`, `GuestSession`). A guest has no applications, subscriptions or WhatsApp rows, so the Dodo and queue steps are no-ops; `deleteGuest` asserts that before it calls.
- "Start over" on the confirm screen deletes the guest at once (`DELETE /api/guest`).
- The sweep logs one line: `guest-sweep: deleted N` (no ids).
- Worst case the bytes live 24 h 30 min. The Privacy page's resume paragraph says "within a day" (decision 2).

### 4.8 Checks, limits and cost

All in `config/rules.json`, read through `modules/governance guestRules()`, keyed by `addressKey(ip)` (never the address), checked with `lib/rate-limit.ts` before anything is stored or any model is called:

| Rule | Start | Key | Why |
|---|---|---|---|
| `guest_uploads_per_address_per_hour` | 5 | `guest-up-ip:<addressKey>` | A person tries two or three resumes; a script tries hundreds. |
| `guest_uploads_per_address_per_day` | 15 | `guest-up-ip-d:<addressKey>` | Shared office or campus address. |
| `guest_uploads_per_guest` | 3 | `guest-up:<guestId>` | Replacing the resume as a guest. |
| `guest_uploads_per_day` | 1000 | `guest-up-all` | The total: past it the upload screen says to try later or send the resume on WhatsApp. The model-cost ceiling. |
| `guest_fit_jobs` | 60 | — | The most jobs `guest-warm` judges for one guest (one today's set plus room); the rest of the feed without verdicts. |
| `guest_profile_saves_per_guest` | 30 / hour | `guest-fix:<guestId>` | The Fix form. |
| `guest_swipes_per_guest` | 300 / day | `guest-swipe:<guestId>` | Swipes are cheap; a ceiling only. |

Cost at the ceiling: 1000 reads (one small-model call each, cached by text) and 1000 × 60 verdicts a day. D5 measures one guest's real cost (tokens per upload and per warm) and writes it in its Done line; `guest_uploads_per_day` is then set from it.

A missing or unknown address (no `x-forwarded-for`) counts against one shared key `guest-up-ip:none` with the per-address limits, so it cannot bypass them.

Governance is untouched for applications: a guest never reaches `check('swipe_right')`; the claimed user does, in step 6.

### 4.9 Security and privacy

- **The cookie.** `wm_guest` = 32 random bytes, base64url; `HttpOnly`, `Secure` over HTTPS (`__Secure-` prefix, as `createSession` does), `SameSite=Lax`, `Path=/`, `Max-Age` 86 400. The database keeps only its SHA-256 (`tokenHash`), so a database read cannot be replayed as a guest. Lookup is by hash, constant work.
- **Fails closed.** A guest is not an Auth.js session: `auth()`, `getCurrentUser()` and every existing route answer a guest as signed out. Only `currentGuest()` reads the cookie, and only `/api/guest/*`, `/api/auth/phone/verify` and the three pages call it.
- **CSRF.** The guest routes are `POST`/`PUT`/`DELETE` with JSON or multipart bodies, `SameSite=Lax` cookies, and check `Origin` against `APP_URL` as the phone routes do.
- **Files.** The resume only through `lib/storage.ts` (`FileBlob`, key `resumes/{guestUserId}/resume.pdf`); never the filesystem. `GET /api/files/{key}` streams only to the owning signed-in user, so a guest's resume is never served back over the files route; the confirm screen shows the parsed rows, not the file.
- **Logs.** No resume text, name, email, number, city or pay in a log line, event, thrown error or queue payload. Logs name a guest as `guest ...<last 6 of id>`. The read's failure reasons are codes (`pdf_required`, `no_text`, `read_failed`).
- **Claim races.** Two tabs entering the code at once: the per-number advisory lock and "the guest row must still exist" make the second a no-op that signs in the same user.
- **Test profiles.** A guest is never a test profile; a claim into a test number follows `phoneUserIsTest`. The hard rule (submit only when `isTest === false`, a right swipe and governance) is unchanged.
- **Hijack of an existing account.** Claiming into an existing account needs that number's WhatsApp code, the same proof as signing in. The guest can only add a resume and two answers, which the owner of the number just typed.
- **Background loops.** Every loop over users must skip `createdVia = 'guest'`: `warmFeeds` (fact 7), WhatsApp drops, push alerts, `learnFromSwipes`, admin counts and the funnel. D5 greps `findMany`/`$queryRaw` over `User`, `Profile`, `Swipe` and lists each in its Done line.

### 4.10 Failure handling

| Failure | Result |
|---|---|
| Read fails | 422 with the code, no guest made, bytes not kept. |
| Upload limit | 429 with `Retry-After`; the screen offers WhatsApp. |
| `guest-warm` fails or is slow | The feed shows `rankedFeed` without verdicts (degraded), as today. |
| Code wrong / expired | As today (`triesLeft`); the guest is untouched. |
| Claim fails after a good code | The code is spent; the sheet says "Something broke, send a new code"; the guest stays; nothing half-moved (one transaction). |
| `swipeRight` refuses after claim | The user is signed in; the refusal's sentence shows on the card (paywall for the free limit). |
| Sweep fails | Logged as `guest-sweep failed: <message>` (no ids); next run retries. |
| Cookie lost before sign-in | The guest is an orphan; deleted at 24 h. A new upload starts over. |

### 4.11 Observability

- Funnel (`lib/funnel.ts`, ids only): `guest_upload`, `guest_read_ok`, `guest_confirm`, `guest_first_right`, `guest_answers`, `guest_code_sent`, `guest_claimed_new`, `guest_claimed_existing`, `guest_expired`.
- Admin: guests today, claimed today (new / existing), expired today, uploads refused by each limit, model tokens spent on guests (from `lib/llm.ts`'s lane totals, lane `guest`).
- An `ApplicationEvent` is written as today for the swiped job once it is an application; nothing before (a guest has no application).

### 4.12 Code map

New: `src/lib/guest.ts`, `src/modules/guest/{index,store,claim,sweep,limits}.ts`, `src/app/api/guest/{resume,profile,answers,swipes}/route.ts`, `src/app/api/guest/route.ts` (DELETE), `src/worker/handlers/guest.ts`, `src/components/patterns/first-apply-sheet.tsx`, `prisma/migrations/20261212000000_guest/migration.sql`, `scripts/guest-test.ts`.

Changed: `src/proxy.ts`; `src/app/onboarding/resume/page.tsx`, `confirm/page.tsx` (a guest viewer; `questions` keeps its redirect, out of the flow); `src/app/(app)/feed/*` (a guest viewer, the sheet on a right swipe); `src/app/api/auth/phone/verify/route.ts` (claim, pending swipe); `src/lib/auth.ts` (the Google `signIn` callback claim, §4.6 step 7); `src/modules/jobs/warm.ts` (skip guests; guest caps); `src/worker/index.ts`, `src/worker/schedule.ts` (the two queues); `config/rules.json`, `src/modules/governance` (`guestRules()`); `prisma/schema.prisma`; `src/app/privacy/page.tsx` (the guest paragraph).

Untouched: `modules/apply`, the runner, `/api/swipes`, `/api/profile/*`.

### 4.13 Env (ARCHITECTURE §11 additions)

- `GUEST_ONBOARDING=1` (web and worker). Unset: today's flow exactly; the guest routes answer 404, the proxy redirects as today, the sweep still runs (so turning it off still deletes what exists). Needs `PHONE_SIGNIN=1`; with it unset the flag is treated as off.
- No new secret: the cookie is a random token stored as a hash; addresses use `addressKey`.

### 4.14 ARCHITECTURE sections to change (in D5's change)

- **§4 Data model:** `GuestSession`; `User.createdVia` value `guest`.
- **§6.1 Onboarding:** rewritten: resume first, signed out; "This is you?"; the standing questions move to the first-Apply sheet (two typed, the rest defaults); sign-in at the first right swipe; the signed-in upload stays for Replace resume.
- **§6.4 Swipe → queue:** a guest's right swipe sets the pending job; the claim calls `swipeRight`.
- **§6.26 Y11 (sign in by the number):** verify claims a guest; the existing-account move.
- **§7 Governance:** the `guest_*` rules.
- **§9 Storage:** a guest's resume is stored under the guest user's key and deleted within 24 h 30 min unless claimed.
- **§11 Env:** `GUEST_ONBOARDING`.
- **§3 Folder structure:** `modules/guest`.

---

## 5. UI

From `design/journey.html` Onboarding and the sign-in sheet; D4 builds the screens signed in, D5 makes them work signed out.

- Upload: Wingman's hello, the drop zone, the two promises ("No account yet. Your WhatsApp number, only when you send." / "Not signed in within a day? I delete the file."), "Read it", "Or send it on WhatsApp". States: idle, reading (the checklist with the scanning face), failed (a sentence and try again), limited (the WhatsApp offer).
- "This is you?": four rows, That's me / Fix something, "Start over" (quiet). Then "Swipe right and I'll ask for your WhatsApp number, once."
- The count, then the feed as today, with no tab bar items that need an account (Applications and Account show the sheet's sign-in instead).
- The sheet, step 1: the job's strip, notice period chips (Now, 30, 60, 90 days), expected pay (₹ lakh a year), "I never guess your pay or notice period. I reuse these."; step 2: "Sign in with your WhatsApp number", "We send a 6-digit code to WhatsApp. No password. Then <Company>'s application goes out.", "Your resume and your N matches come with you.", the number, Send code, the code; the terms line. Dismissing the sheet puts the card back.
- Every state light and dark at 390 px; the sheet centred at 1440 px as the prototype draws it.

---

## 6. API

All behind `GUEST_ONBOARDING=1` (else 404). Errors are `{ error: code }`.

| Route | Body | Answers |
|---|---|---|
| `POST /api/guest/resume` | multipart `resume` | 200 `{ ok, next }` and the cookie; 400 `pdf_required`; 422 read failure; 429 `rate_limited` + `Retry-After`; 503 `guests_full` (the daily total). |
| `PUT /api/guest/profile` | the profile edit schema | 200; 401 `no_guest`; 422 invalid. |
| `PUT /api/guest/answers` | `{ notice_period, expected_ctc, accept_acknowledgements? }` | 200; 401; 422. |
| `POST /api/guest/swipes` | `{ jobId, direction }` | left 200; right 200 `{ needsSignIn: true }`; 401; 404 `job_not_found`. |
| `DELETE /api/guest` | — | 200, the guest deleted, the cookie cleared. |
| `POST /api/auth/phone/verify` | unchanged | gains `applicationId?`, `refused?` (a rule code) and `claimed: "new" | "existing"` when a guest was claimed. |

---

## 7. Testing

- `scripts/guest-test.ts` (PASS/FAIL, against the database with test fixtures, no model: `ingestResume` with the sample profile): make a guest; the cookie hash finds it; `getCurrentUser` is null with only the guest cookie; claim into a new number makes `phone_web` with no row moved; claim into an existing user moves the resume, keeps the target's own answers but the two, merges left swipes, deletes the guest and its `FileBlob`; a guest older than 24 h is swept with every row in fact 3 gone; a claimed user is never swept; the upload limits refuse the sixth upload in an hour from one address and the 1001st in a day.
- `scripts/guest-pii-test.ts`: runs the upload, claim and sweep with a fixture resume and asserts the captured log lines contain none of its name, email, phone or city.
- Manual on the dev server with a test number (`WHATSAPP_TEST_NUMBERS`) and the mock form: signed out, upload → this is you → the count → swipe right → the two answers → the number → the code → the mock job's application runs; a second browser, the same test number: the existing-account move. Screenshots at 390 px light and dark.
- D5's Done when (from the task): signed out, a resume shows matches; the first Apply asks the two things and the number, the code signs in, and the swiped job is applied to; an unsigned guest's resume is gone after a day (the sweep run with the clock moved, the `FileBlob` count by key printed before and after).

---

## 8. Rollout

1. Migration with `prisma migrate deploy`.
2. Deploy web and worker with `GUEST_ONBOARDING` unset: the sweep runs, nothing else changes.
3. Turn it on in development; `guest-test`, `guest-pii-test`, the manual run.
4. Production on, `guest_uploads_per_day` at 200 for the first week; read the admin numbers (claims, cost per guest); raise.
5. Off again is one env change; guests already made are swept within a day.

---

## 9. Risks

| Risk | Mitigation |
|---|---|
| Model cost from scripted uploads | Per-address, per-guest and total limits before any model call; `guest_fit_jobs`; the total is the ceiling. A bot check (Turnstile) would be a new library; only if the numbers show abuse (decision 6). |
| A guest reaches an account route | Fails closed by design (§3 c); `guest-test` checks `getCurrentUser` is null. |
| A guest swept after claim | `deleteGuest` refuses unless `createdVia = 'guest'`; the claim changes it in the same transaction. |
| A background loop works for guests | The §4.9 list; `warmFeeds` excluded in D5; any loop missed costs a model call, never an application. |
| A person with a Google account and no number makes a second account | The sheet's "Signed up with Google before?" while the move is open (§4.6 step 7). |
| Existing account's resume replaced by mistake | The replace keeps the person's details and the user's own answers (§9 rules); decision 4 lets the owner choose to keep the old resume instead. |
| Meta's code template not approved | `PHONE_SIGNIN` off turns the guest flow off with it (§4.13). |

---

## 10. Tasks

D5 in [docs/tasks/12-journey.md](../tasks/12-journey.md#d5) builds this design. It is more than one session of work; when the owner approves, D5 splits into D5a (migration, `modules/guest`, the guest routes, the sweep, the tests), D5b (the pages and the proxy, signed out up to the feed), D5c (the sheet, the claim in verify, the pending swipe), each with its own Done when from §7.

---

## 11. Decisions for the owner (open until approved)

1. **The guest is a `User` row marked `guest`, reached only by its own cookie** (§3 c), not a separate store and not a signed-in session.
2. **Deleted 24 hours after the upload, not after the last visit**, by a sweep every 30 minutes (so at most 24 h 30 min); the Privacy page says "within a day".
3. **Only notice period and expected pay are asked.** Current CTC: `0` under a year of experience as today; otherwise asked on the first form that needs it (never guessed: a sensitive key). Job type, place and citizenship stay defaults from the resume. `accept_acknowledgements` (tick routine privacy and "my answers are true" boxes): a pre-ticked line on the sheet's first step, as today's confirm screen pre-ticks it, or not asked here and asked on the first form that needs it.
4. **Existing account: the new resume replaces the stored one** (today's replace rules keep the person's details and the user's own answers), and the two answers overwrite. Alternative: keep the account's resume and drop the guest's.
5. **The starting limits** in §4.8 (5 an hour and 15 a day per address, 3 per guest, 1000 a day in total, 200 in the first week; 60 jobs judged per guest).
6. **No bot check (captcha) at launch**; added only if the numbers show abuse.
7. **Share links keep sign-in first** for now (non-goal); moving them into the guest flow is a later task.

---

## 12. Sources

- `design/journey.html` (Onboarding, the sign-in sheet), owner 12 Dec.
- ARCHITECTURE §6.1, §6.4, §6.26 (Y10, Y11, Y12), §6.28, §9.
- Code read 12 Dec: `src/app/onboarding/*/page.tsx`, `src/proxy.ts`, `src/app/api/profile/resume/route.ts`, `src/app/api/auth/phone/verify/route.ts`, `src/modules/account/index.ts` (`deleteAccount`), `src/lib/rate-limit.ts`, `src/lib/visitor.ts`, `src/modules/jobs/warm.ts`, `src/modules/whatsapp/phone-code.ts` (`addressKey`), `prisma/schema.prisma` (`User`, `Session`, `FileBlob`, `PhoneCode`).
