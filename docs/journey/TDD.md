# Resume first, sign in before the first swipe — technical design (Phase D: D0 for D5)

Version 2, 12 Dec 2026, approved by the owner the same day (version 1 the same day: guest swiping, sign-in at the first right swipe; the owner simplified it). Owner, 12 Dec: `design/journey.html` is the spec for the whole app; its Onboarding section starts with the resume, not an account. Owner, 5 Dec: the WhatsApp number is the account (ARCHITECTURE §6.26 Y10, Y11). This is the design D5 builds. ARCHITECTURE stays the source of truth: D5 copies the decisions here into the sections listed in §4.14 when it lands.

The flow (owner, 12 Dec, simplified):
1. Signed out, the visitor uploads a resume ("No account yet. Your WhatsApp number, only when you send." / "Not signed in within a day? I delete the file.").
2. They see it read ("This is you?") and their matches: today's count and the top cards, view only.
3. Before the first swipe, they sign in by WhatsApp code. The two standing questions (notice period: Now, 30, 60, 90 days; expected pay, ₹ lakh a year) sit on the same sheet, just before the number.
4. On the code, everything belongs to the account (new or existing) and the deck opens signed in.

A guest never swipes. The guest exists only between the upload and the code.

---

## 1. Goals and non-goals

Goals:
1. A signed-out visitor can upload a resume, correct the read, and see today's count and the top cards with no account.
2. One sheet asks notice period and expected pay, then signs in by a WhatsApp code; the deck then opens signed in, every rule of §6.4 and §7 unchanged.
3. Signing in with a number nobody holds makes the guest the account. Signing in with a number that has an account moves the guest's resume, profile fixes and the two answers into it (the new resume replaces the old one, owner 12 Dec).
4. A guest who does not sign in within 24 hours of the upload is deleted: the resume bytes, the profile, the answers, every row that names them.
5. Guest uploads and the matching they cause are rate-limited per address and in total, so a signed-out page cannot run up the model bill.
6. No resume text, number, email or name in a log line, event or thrown error.

Non-goals:
- No guest swipes, applications or saved intents. A guest never has a `Swipe` or an `Application`, never reaches the queue, never opens a browser.
- No guest Account, Applications, Pro, search filters or WhatsApp linking.
- Share links (Phase U) keep today's path (sign in, then the job). Moving them into this flow is a later change.
- Google sign-in is not offered in the sheet (the number is the account), except the "Signed up with Google before?" line while `GOOGLE_SIGNIN_UNTIL` is ahead (§4.6).
- The chat onboarding (Y14) is unchanged; "Or send it on WhatsApp" on the upload screen keeps linking to it.

---

## 2. Facts the design rests on (the code, 12 Dec)

1. Every onboarding page redirects a signed-out request to `/sign-in`: `src/app/onboarding/resume/page.tsx:12`, `questions/page.tsx:19`, `confirm/page.tsx:22`. `src/proxy.ts` sends any signed-out path other than `/`, `/sign-in` and the public pages to `/sign-in`.
2. Everything that reads a resume or builds a feed is keyed by `userId`: `ingestResume(userId, bytes, opts)` (`modules/profile`), `rankedFeed(userId, …)` (`modules/jobs/match.ts:893`), `warmUser(userId)` (`modules/jobs/warm.ts:47`), the resume key `resumes/{userId}/resume.pdf` (`lib/storage.ts`, §9), `Answer`, `DailySet`, `CandidateBrief`, `JobJudgement` (by profile id), `FeedGap`, `FeedScan`.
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

- (a) **A `GuestSession` row with the parsed profile as JSON, the resume under `guests/{id}/`.** Nothing guest-shaped touches `User`. But every reader in fact 2 takes a `userId`: the count, the top cards, the brief and the verdicts would each need a second path for a guest, and the move at sign-in would copy JSON into every table.
- (b) **A real `User` row, `createdVia = "guest"`, signed in by an Auth.js session.** Every reader works unchanged. But `auth()` would then call the guest signed in: every route that only checks `getCurrentUser()` (swipes, applications, account, billing, WhatsApp) would serve a guest, and each would need a guard. One forgotten guard and a guest applies with no number.
- (c) **A real `User` row, `createdVia = "guest"`, reached only through its own cookie.** The readers work unchanged, but the cookie is not an Auth.js session: `auth()` and `getCurrentUser()` return null for a guest, so every existing route stays closed to them with no change. Only the guest routes (§6) and two pages read the guest cookie, through one function.

**Decision: (c).** It reuses every reader and the deletion (fact 3), and it fails closed: a route nobody updated, `/api/swipes` included, still says "unauthorized" to a guest.

**At sign-in, new number:** the guest becomes the account in place (no row moves; `createdVia` → `phone_web`, the `WhatsAppLink` is made). **Existing number:** the guest's resume and answers move into that account (§4.6), then the guest is deleted.

---

## 4. Architecture

### 4.1 Components

| Piece | Where | Does |
|---|---|---|
| Guest cookie and lookup | `src/lib/guest.ts` (new) | `wm_guest` cookie: make, read, clear; `currentGuest()` → `{ userId, sessionId }` or null. Web only; never imported by the worker. |
| Guest module | `src/modules/guest` (new; `index.ts`, `store.ts`, `claim.ts`, `sweep.ts`, `limits.ts`) | Make a guest, the upload limits, claim into a user (§4.6), the 24 h sweep. Imported by web routes and the worker; never imports `apply`. |
| Guest routes | `src/app/api/guest/*` (new) | Upload, fix the profile, the two answers, start over (§6). |
| Phone verify | `src/app/api/auth/phone/verify/route.ts` | After a good code: claim the guest if the request has a guest cookie. |
| Pages | `src/app/onboarding/resume`, `confirm` | Accept a guest as well as a user (one `viewer()` helper). The confirm page shows "This is you?", the count and the top cards view only, and the sheet. |
| Sheet | `src/components/patterns/sign-in-sheet.tsx` (new) | The two questions, then `phone-code-form.tsx` in the sheet (D5's UI, from `design/journey.html`). |
| Worker | `src/worker/handlers/guest.ts` (new) | `guest-warm` (build the guest's count and top cards) and `guest-sweep` (deletion). |
| Proxy | `src/proxy.ts` | Lets a signed-out request reach `/onboarding/resume`, and `/onboarding/confirm` with a guest cookie, behind the flag. `/feed` stays signed-in only. |

### 4.2 Queues (pg-boss)

- `guest-warm` `{ userId }`, `singletonKey` the user id, `retryLimit` 1, `expireInSeconds` 300. Enqueued by the guest upload. Runs `warmUser(userId)` with the guest cap (§4.8): the brief, the verdicts for at most `guest_fit_jobs` jobs, today's set. No `prescan` for a guest. At claim the set is the account's (new number) or is rebuilt for it (existing number), so the deck that opens is the one the guest saw.
- `guest-sweep` `{}`, scheduled `*/30 * * * *` UTC (`worker/schedule.ts`), `missed: "once"`. Deletes guests past their expiry (§4.7).
- At claim (§4.6) the normal `prescan` is enqueued for the account, as the signed-in upload does today.
- Payloads carry ids only, never a name, number or text.

### 4.3 Data model (Prisma additions)

Migration `20261212000000_guest`, additive, written by hand, applied with `prisma migrate deploy` only (never `migrate dev`/`diff` against Neon).

```prisma
model GuestSession {
  id         String   @id @default(cuid())
  tokenHash  String   @unique   // sha256 of the cookie's 32 random bytes; the token itself is never stored
  userId     String   @unique   // the guest User
  addressKey String?            // addressKey(ip) at creation, for the per-address limits; never the address
  expiresAt  DateTime           // createdAt + 24 h; never extended
  createdAt  DateTime @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@index([expiresAt])
}
```

`User`: `createdVia` gains the value `guest` (a string today; no enum change); the relation field `guestSession GuestSession?`. The guest `User.email` is a placeholder (`lib/placeholder-email.ts`), as a phone-made user's.

Nothing else changes: the guest's `Profile`, `Answer`, `DailySet`, `CandidateBrief`, `FileBlob` are ordinary rows of the guest user.

### 4.4 Guest state machine

```
(none) --upload ok--> guest --fix, the two answers--> guest
guest --code ok--> claimed (GuestSession gone; user signed in; deck opens)
guest --expiresAt passed (sweep) or "Start over"--> deleted
guest --cookie lost--> orphan --expiresAt passed--> deleted
```

- No row exists before a resume is accepted: a visitor who only opens the upload page costs nothing and leaves nothing.
- A failed read (not a PDF, no text, model refused) leaves no guest: the user made for it is deleted at once and the bytes are not kept.
- A second upload by the same guest replaces the resume (today's replace rules, §9) within the upload limits.
- Back within the day in the same browser: the cookie finds the guest and the visitor resumes where they left off (`/onboarding/resume` sends a guest with a profile on to `/onboarding/confirm`, their fixes and answers kept). After the sweep, or in another browser, nothing is left and they start from zero (owner, 12 Dec).
- A request with both a signed-in session and a guest cookie is the signed-in user; the guest cookie is ignored there and cleared at the next guest route.

### 4.5 Sequence: upload, read, matches (signed out)

1. `GET /onboarding/resume` signed out: the proxy lets it through with the flag on. The page shows the upload with the two promises.
2. `POST /api/guest/resume` (multipart, the same checks as `/api/profile/resume`: `%PDF`, at most 5 MB). Limits first (§4.8), counted only for a real PDF. Then: make the guest `User` (`createdVia guest`, placeholder email), `ingestResume(guestId, bytes, { emailLater: true })` (stores `resumes/{guestId}/resume.pdf` through `lib/storage.ts`, seeds the `source=resume` answers), make `GuestSession` (`expiresAt` now + 24 h), set the cookie. A failed read deletes the just-made user (`deleteGuest`) and answers 422 as today.
3. Enqueue `guest-warm`. Answer `{ ok, next: "/onboarding/confirm" }`.
4. `/onboarding/confirm` for a guest: "This is you?" (four rows). Fix saves through `PUT /api/guest/profile` (the same Zod schema as `PUT /api/profile`). A resume with no email asks for it here (`profile_email_missing` would block the first application otherwise).
5. "That's me" → `/feed`, the guest's own feed (owner, 12 Dec: the real deck, not a view-only list; was view only in D5b). The proxy lets a guest reach `/feed` and `/applications` and nothing under them; `app/(app)/layout.tsx` gives a guest the same nav with "Sign in" in the profile's place and one sign-in sheet (`components/guest-sheet.tsx`), and no poller or notifier. The count plays once per tab (`daily-reveal`, "Start swiping"). The cards read the guest's `DailySet` built by `guest-warm` through `GET /api/guest/matches` (its read limits); a page load never calls the model. While the set is not built the reveal waits (its loading state), up to 20 s, then shows what `rankedFeed` has without verdicts (the feed's existing degraded mode), its best 12.
6. The deck is the signed-in `SwipeDeck` in guest mode (`feed/guest-feed.tsx`): the same card, stage, keys and, from 1024 px, the job pane (its posting read by `jobAbout` under the guest's `about` limit); no job page, no refill. Skip is `POST /api/guest/swipes` (same origin, the `swipe` limit), an ordinary left `Swipe` of the guest's user, so the feed leaves it out and it carries over on claim. A right swipe never leaves the page: the stage springs the card back (`onHold`) and the sheet opens with that job pending (kept in this tab's `sessionStorage`, `components/guest-pending.ts`: id, title, company). The route refuses `direction: right` with 403 `sign_in_required`, and `/api/swipes` answers a guest 401: a guest never applies.

### 4.6 Sequence: the sheet, sign-in and the move

1. The sheet (guest feed, 12 Dec): "Sign in with your WhatsApp number", "Then <Company>'s application goes out." when a job is pending, the ✓ line, the number, and above Send code the acknowledgement line. Send code first calls `POST /api/guest/intent`: `accept_acknowledgements` `Yes` as the guest's answer (decision 8 in §11; the visible line is the ask, ARCHITECTURE 6.18), the defaults today's confirm writes where the guest has none (`current_ctc` `0` under a year of experience, `employment_type`, `preferred_location`, `citizenship` from the resume's country), and the claim intent. Notice and pay are no longer asked before the sign-in (step 6).
2. Then the number: `POST /api/auth/phone/start` unchanged (purpose `signin`, its limits).
3. The code: `POST /api/auth/phone/verify` checks it as today. Then, when the request carries a valid guest cookie, `claimGuest(guest, phone)` in one transaction under `pg_advisory_xact_lock(hashtext('guest-claim:' || phoneKey))`:
   - **Nobody holds the number:** the guest is the account. `User.createdVia` → `phone_web`; `WhatsAppLink` made as `createPhoneUser` does (`source phone_code`, `consentAt` now); a number in `WHATSAPP_TEST_NUMBERS` sets `Profile.isTest = true` (`phoneUserIsTest`); `GuestSession` deleted. No row moves.
   - **The number has an account (`target`):** the guest moves into it:
     - Resume: the new resume replaces the old one (owner, 12 Dec). The guest's bytes go through `ingestResume(target, bytes)` with today's replace rules (§9: the person's details stay, skills, roles, education, title, years and text from the new resume). The parse is a cache hit (same text). Profile fixes made on "This is you?" carry over (they are in the guest's profile, which the replace reads).
     - Answers: the two typed in the sheet overwrite the target's (they are the user's newest own words; since the guest feed they are asked after the claim, so a guest rarely has them).
     - Skips: the guest's left swipes are copied; where the account already swiped the same job, its own swipe stays. The guest's `source=resume` and default answers are written only where the target has no answer for that key. A target's `source=user` answer is never replaced by anything but the sheet's two.
     - The target's swipes, applications, plan and WhatsApp link are untouched.
     - Then `deleteGuest(guestId)` (§4.7), outside the transaction, after commit; `warmUser(target)` is enqueued so the deck reflects the new resume.
   - A target that is mid-deletion, or a test profile while the guest is not (or the reverse): the claim refuses with `account_unavailable`, the guest stays, and the sheet says so in a sentence.
4. `createSession(userId)`, the guest cookie cleared, the normal `prescan` enqueued. The verify response gains `claimed: "new" | "existing"` and `next: "/feed"`; the deck opens signed in and every swipe from here is an ordinary `/api/swipes` call.
5. "Signed up with Google before?" (only while `GOOGLE_SIGNIN_UNTIL` is ahead): Google sign-in with the guest cookie kept; the flow's own redirect, `GET /api/guest/claim?c=`, runs the same claim with `target` the Google user (the existing-account branch; the intent bound to that one flow, re-review 1), then `/add-number`.
6. "Two things, once" (`feed/pending-send.tsx`): signed in, the feed finds the pending job in the tab and shows notice (Now, 30, 60, 90 days) and expected pay (₹ lakh a year), pre-filled from the account's answers, "I never guess your pay or notice period. I reuse these." "Send it" saves both (`PUT /api/answers`, `source=user`) and applies through `POST /api/swipes` (governance, the free allowance, the queue), then opens the application. Nothing is sent without that tap: the pending job in `sessionStorage` is only what the next screen offers; "Not now" drops it.

### 4.7 Deletion after 24 hours

- `expiresAt` is set once, at the upload, to 24 h later, and never extended: the promise on the upload screen is "within a day", not "a day after your last visit".
- `guest-sweep` (every 30 minutes) selects `User` where `createdVia = 'guest'` and (its `GuestSession.expiresAt < now()` or it has no `GuestSession` and `createdAt < now() - 24 h`), 200 at a time, and calls `deleteGuest` for each.
- `deleteGuest(userId)` refuses unless `createdVia = 'guest'` (a claimed user can never be swept), asserts the user has no applications, subscriptions or WhatsApp rows, then calls `deleteAccount(userId)` (fact 3): `FileBlob` through `storage.deleteForUser`, `JobJudgement`, `FeedGap`, `FeedScan`, `RateEvent` keys ending in the id, the user and its cascades (`Profile`, `Answer`, `DailySet`, `CandidateBrief`, `GuestSession`).
- "Start over" on the confirm screen deletes the guest at once (`DELETE /api/guest`).
- The sweep logs one line: `guest-sweep: deleted N` (no ids).
- Worst case the bytes live 24 h 30 min. The Privacy page's resume paragraph says "within a day".

### 4.8 Checks, limits and cost

All in `config/rules.json`, read through `modules/governance guestRules()`, keyed by `addressKey(ip)` (never the address), checked with `lib/rate-limit.ts` before anything is stored or any model is called:

| Rule | Start | Key | Why |
|---|---|---|---|
| `guest_uploads_per_address_per_hour` | 5 | `guest-up-ip:<addressKey>` | A person tries two or three resumes; a script tries hundreds. |
| `guest_uploads_per_address_per_day` | 15 | `guest-up-ip-d:<addressKey>` | Shared office or campus address. |
| `guest_uploads_per_guest` | 3 | `guest-up:<guestId>` | Replacing the resume as a guest. |
| `guest_uploads_per_day` | 1000 | `guest-up-all` | The total: past it the upload screen says to try later or send the resume on WhatsApp. The model-cost ceiling. |
| `guest_fit_jobs` | 60 | — | The most jobs `guest-warm` judges for one guest; the cards beyond are shown without verdicts. |
| `guest_profile_saves_per_guest` | 30 / hour | `guest-fix:<guestId>` | The Fix form and the two answers. |

Cost at the ceiling: 1000 reads (one small-model call each, cached by text) and 1000 × 60 verdicts a day. D5 measures one guest's real cost (tokens per upload and per warm) and writes it in its Done line; `guest_uploads_per_day` is then set from it.

A missing or unknown address (no `x-forwarded-for`) counts against one shared key `guest-up-ip:none` with the per-address limits, so it cannot bypass them.

Governance is untouched: a guest never reaches `check('swipe_right')`; the signed-in user does, on their first swipe.

### 4.9 Security and privacy

- **The cookie.** `wm_guest` = 32 random bytes, base64url; `HttpOnly`, `Secure` over HTTPS (`__Secure-` prefix, as `createSession` does), `SameSite=Lax`, `Path=/`, `Max-Age` 86 400. The database keeps only its SHA-256 (`tokenHash`), so a database read cannot be replayed as a guest.
- **Fails closed.** A guest is not an Auth.js session: `auth()`, `getCurrentUser()` and every existing route answer a guest as signed out. Only `currentGuest()` reads the cookie, and only `/api/guest/*`, `/api/auth/phone/verify` and the two onboarding pages call it.
- **CSRF.** The guest routes are `POST`/`PUT`/`DELETE` with JSON or multipart bodies, `SameSite=Lax` cookies, and check `Origin` against `APP_URL` as the phone routes do.
- **Files.** The resume only through `lib/storage.ts` (`FileBlob`, key `resumes/{guestUserId}/resume.pdf`); never the filesystem. `GET /api/files/{key}` streams only to the owning signed-in user, so a guest's resume is never served back; the confirm screen shows the parsed rows, not the file.
- **Logs.** No resume text, name, email, number, city or pay in a log line, event, thrown error or queue payload. Logs name a guest as `guest ...<last 6 of id>`. The read's failure reasons are codes (`pdf_required`, `no_text`, `read_failed`).
- **Claim races.** Two tabs entering the code at once: the per-number advisory lock and "the guest row must still exist" make the second a no-op that signs in the same user.
- **Test profiles.** A guest is never a test profile; a claim into a test number follows `phoneUserIsTest`. The hard rule (submit only when `isTest === false`, a right swipe and governance) is unchanged.
- **Claiming into an existing account** needs that number's WhatsApp code, the same proof as signing in. The guest can only add a resume and two answers, which the owner of the number just typed.
- **Background loops.** Every loop over users must skip `createdVia = 'guest'`: `warmFeeds` (fact 7), WhatsApp drops, push alerts, `learnFromSwipes`, admin counts and the funnel. D5 greps `findMany`/`$queryRaw` over `User` and `Profile` and lists each in its Done line.

### 4.10 Failure handling

| Failure | Result |
|---|---|
| Read fails | 422 with the code, no guest made, bytes not kept. |
| Upload limit | 429 with `Retry-After`; the screen offers WhatsApp. |
| `guest-warm` fails or is slow | The cards show `rankedFeed` without verdicts (degraded), as today. |
| Code wrong / expired | As today (`triesLeft`); the guest is untouched. |
| Claim fails after a good code | The code is spent; the sheet says "Something broke, send a new code"; the guest stays; nothing half-moved (one transaction). |
| Sweep fails | Logged as `guest-sweep failed: <message>` (no ids); next run retries. |
| Cookie lost before sign-in | The guest is an orphan; deleted at 24 h. A new upload starts over. |

### 4.11 Observability

- Funnel (`lib/funnel.ts`, ids only): `guest_upload`, `guest_read_ok`, `guest_confirm`, `guest_sheet_open`, `guest_answers`, `guest_code_sent`, `guest_claimed_new`, `guest_claimed_existing`, `guest_expired`.
- Admin: guests today, claimed today (new / existing), expired today, uploads refused by each limit, model tokens spent on guests (from `lib/llm.ts`'s lane totals, lane `guest`).

### 4.12 Code map

New: `src/lib/guest.ts`, `src/modules/guest/{index,store,claim,sweep,limits}.ts`, `src/app/api/guest/{resume,profile,answers}/route.ts`, `src/app/api/guest/route.ts` (DELETE), `src/worker/handlers/guest.ts`, `src/components/patterns/sign-in-sheet.tsx`, `prisma/migrations/20261212000000_guest/migration.sql`, `scripts/guest-test.ts`, `scripts/guest-pii-test.ts`.

Changed: `src/proxy.ts`; `src/app/onboarding/resume/page.tsx`, `confirm/page.tsx` (a guest viewer, the view-only cards, the sheet; `questions` keeps its redirect, out of the flow); `src/app/api/auth/phone/verify/route.ts` (the claim); `src/lib/auth.ts` (the Google `signIn` callback claim, §4.6 step 5); `src/modules/jobs/warm.ts` (skip guests; the guest cap); `src/worker/index.ts`, `src/worker/schedule.ts` (the two queues); `config/rules.json`, `src/modules/governance` (`guestRules()`); `prisma/schema.prisma`; `src/app/privacy/page.tsx` (the guest paragraph).

Untouched: `modules/apply`, the runner, `/api/swipes`, `/feed`, `/api/profile/*`.

### 4.13 Env (ARCHITECTURE §11 additions)

- `GUEST_ONBOARDING=1` (web and worker). Unset: today's flow exactly; the guest routes answer 404, the proxy redirects as today, the sweep still runs (so turning it off still deletes what exists). Needs `PHONE_SIGNIN=1`; with it unset the flag is treated as off.
- No new secret: the cookie is a random token stored as a hash; addresses use `addressKey`.

### 4.14 ARCHITECTURE sections to change (in D5's change)

- **§3 Folder structure:** `modules/guest`.
- **§4 Data model:** `GuestSession`; `User.createdVia` value `guest`.
- **§6.1 Onboarding:** rewritten: resume first, signed out; "This is you?"; the count and the top cards view only; the sign-in sheet with the two standing questions (the rest defaults) before the first swipe; the signed-in upload stays for Replace resume.
- **§6.26 Y11 (sign in by the number):** verify claims a guest; the existing-account move.
- **§7 Governance:** the `guest_*` rules.
- **§9 Storage:** a guest's resume is stored under the guest user's key and deleted within 24 h 30 min unless claimed; on an existing number it replaces the account's resume.
- **§11 Env:** `GUEST_ONBOARDING`.

---

## 5. UI

From `design/journey.html` Onboarding and the sign-in sheet; D4 builds the screens signed in, D5 makes them work signed out.

- Upload: Wingman's hello, the drop zone, the two promises ("No account yet. Your WhatsApp number, only when you send." / "Not signed in within a day? I delete the file."), "Read it", "Or send it on WhatsApp". States: idle, reading (the checklist with the scanning face), failed (a sentence and try again), limited (the WhatsApp offer).
- "This is you?": four rows, That's me / Fix something, "Start over" (quiet).
- The count ("Checked N open jobs", once per tab), "Start swiping", and under it "Swipe right and I'll ask for your WhatsApp number, once." Then the real deck (guest feed, 12 Dec): the card, Skip and Apply, ← →, the job pane from 1024 px; "N jobs that fit you" over it; when the cards run out, "That's every match for now" and Sign in. The nav's profile slot is "Sign in"; Applications is "Nothing sent yet" with Sign in with WhatsApp.
- The sheet: "Sign in with your WhatsApp number", "We send a 6-digit code to WhatsApp. No password. Then <Company>'s application goes out.", "Your resume and your N matches come with you. Signed in before? This resume replaces the one there.", the number, the acknowledgement line, Send code, the code; the terms line; Google while the move is open. Dismissing it goes back to the cards (the held card is still on top) and drops the pending job.
- Signed in, "Two things, once": notice period chips (Now, 30, 60, 90 days), expected pay (₹ lakh a year), "I never guess your pay or notice period. I reuse these.", Send it, Not now.
- Every state light and dark at 390 px; the sheet centred at 1440 px as the prototype draws it.

---

## 6. API

All behind `GUEST_ONBOARDING=1` (else 404). Errors are `{ error: code }`.

| Route | Body | Answers |
|---|---|---|
| `POST /api/guest/resume` | multipart `resume` | 200 `{ ok, next }` and the cookie; 400 `pdf_required`; 422 read failure; 429 `rate_limited` + `Retry-After`; 503 `guests_full` (the daily total). |
| `PUT /api/guest/profile` | the profile edit schema | 200; 401 `no_guest`; 422 invalid. |
| `POST /api/guest/intent` | — (writes `accept_acknowledgements` `Yes` and the defaults; replaces `PUT /api/guest/answers`, 12 Dec) | 200 `{ claim }`; 401; 403 another origin; 429. |
| `GET /api/guest/matches` | `?fallback=1` after 20 s | 200 `{ stats, picks, jobs }`; 202 while unbuilt; 401; 429. |
| `POST /api/guest/swipes` | `{ jobId, direction }` | 200 (a skip); 403 `sign_in_required` for `right`, 403 another origin; 401; 404; 409 `already_swiped`; 429. |
| `DELETE /api/guest` | — | 200, the guest deleted, the cookie cleared. |
| `POST /api/auth/phone/verify` | unchanged | gains `claimed: "new" | "existing"` when a guest was claimed; `next` is `/feed`. |

---

## 7. Testing

- `scripts/guest-test.ts` (PASS/FAIL, against the database with test fixtures, no model: `ingestResume` with the sample profile): make a guest; the cookie hash finds it; `getCurrentUser` is null with only the guest cookie and `/api/swipes` answers 401; claim into a new number makes `phone_web` with no row moved; claim into an existing user replaces the resume, keeps the target's own answers but the two, leaves its swipes and applications alone, deletes the guest and its `FileBlob`; a guest older than 24 h is swept with every row in fact 3 gone; a claimed user is never swept; the upload limits refuse the sixth upload in an hour from one address and the 1001st in a day.
- `scripts/guest-pii-test.ts`: runs the upload, claim and sweep with a fixture resume and asserts the captured log lines contain none of its name, email, phone or city.
- Manual on the dev server with a test number (`WHATSAPP_TEST_NUMBERS`) and the mock form: signed out, upload → this is you → the count and cards → Start swiping → the two answers → the number → the code → the deck signed in; a right swipe on the mock job applies. A second browser, the same test number: the existing-account move. Screenshots at 390 px light and dark.
- D5's Done when: signed out, a resume shows the count and cards; Start swiping asks the two things and the number, the code signs in and the deck opens; an unsigned guest's resume is gone after a day (the sweep run with the clock moved, the `FileBlob` count by key printed before and after).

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
| Model cost from scripted uploads | Per-address, per-guest and total limits before any model call; `guest_fit_jobs`; the total is the ceiling. A bot check (Turnstile) would be a new library; only if the numbers show abuse (decision 7). |
| A guest reaches an account route | Fails closed by design (§3 c); `guest-test` checks `getCurrentUser` is null and `/api/swipes` is 401. |
| A guest swept after claim | `deleteGuest` refuses unless `createdVia = 'guest'`; the claim changes it in the same transaction. |
| A background loop works for guests | The §4.9 list; `warmFeeds` excluded in D5; any loop missed costs a model call, never an application. |
| A person with a Google account and no number makes a second account | The sheet's "Signed up with Google before?" while the move is open (§4.6 step 5). |
| Visitors leave at the sheet, before seeing a swipe | The funnel's `guest_sheet_open` → `guest_claimed_*` rate; the cards are shown in full before the sheet so the value is seen first. |
| Meta's code template not approved | `PHONE_SIGNIN` off turns the guest flow off with it (§4.13). |

---

## 10. Tasks

D5 in [docs/tasks/12-journey.md](../tasks/12-journey.md#d5) builds this design. When the owner approves, D5 splits in two, each with its own Done when from §7:
- **D5a — the guest and the claim:** migration, `modules/guest`, the guest routes, the claim in phone verify, the sweep, `warmFeeds` and the other loops skipping guests, `guest-test` and `guest-pii-test`.
- **D5b — the screens signed out:** the proxy, the upload and confirm pages for a guest, the view-only cards, the sign-in sheet; the manual run.

---

## 11. Decisions

Closed with the owner, 12 Dec (the simplified flow):
1. The guest exists only from the upload to the code; no guest swipes, no saved right swipe, nothing but the resume, the profile and the two answers to move.
2. The two standing questions sit on the sign-in sheet, just before the number, before the first swipe.
3. On an existing number, the new resume replaces the old one (today's replace rules keep the person's details and the user's own answers).

Closed with the owner, 12 Dec (approved as written):
4. **The guest is a `User` row marked `guest`, reached only by its own cookie** (§3 c), not a separate store and not a signed-in session; deleted 24 hours after the upload (not after the last visit) by a sweep every 30 minutes, so at most 24 h 30 min. Back within the day in the same browser, the visitor resumes where they left off (the cookie finds the guest; `/onboarding/resume` sends them on to `/onboarding/confirm`); otherwise everything is gone and they start from zero.
5. **Only notice period and expected pay are asked on the sheet.** Current CTC: `0` under a year of experience as today; otherwise asked on the first form that needs it (never guessed).
6. **The starting limits** in §4.8 (5 an hour and 15 a day per address, 3 per guest, 1000 a day in total, 200 in the first week; 60 jobs judged per guest).
7. **No bot check (captcha) at launch**; added only if the numbers show abuse.

Closed with the owner, 12 Dec (after the approval):
8. **Acknowledgements are accepted automatically.** The sheet's answers route writes `accept_acknowledgements` = `Yes` (`source=user`) with no question; the sheet tells the user in one line. Under the hard rule this covers what that permission covers today (`modules/apply/acknowledgement.ts`): required privacy notices, "my answers are true" and arbitration acknowledgements. Marketing opt-ins and certifications of facts (work authorization, age, record) stay never auto-ticked; changing that is a change to CLAUDE.md's hard rules, not to this design.

---

## 12. Sources

- `design/journey.html` (Onboarding, the sign-in sheet), owner 12 Dec; the owner's simplification of 12 Dec (version 2).
- ARCHITECTURE §6.1, §6.4, §6.26 (Y10, Y11, Y12), §9.
- Code read 12 Dec: `src/app/onboarding/*/page.tsx`, `src/proxy.ts`, `src/app/api/profile/resume/route.ts`, `src/app/api/auth/phone/verify/route.ts`, `src/modules/account/index.ts` (`deleteAccount`), `src/lib/rate-limit.ts`, `src/lib/visitor.ts`, `src/modules/jobs/warm.ts`, `src/modules/whatsapp/phone-code.ts` (`addressKey`), `prisma/schema.prisma` (`User`, `Session`, `FileBlob`, `PhoneCode`).
