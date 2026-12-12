# Phase D — The journey: Wingman's face, voice and flow, built to the prototype

Owner, 12 Dec: the journey prototype is the spec, "make the app fit like the design". `design/journey.html` (the artifact "Wingman: the whole journey", copied with its media) wins where it differs from look B or DESIGN.md: white page, heavy display type, orange in Wingman's lines and the "0 typed by you" tile, the face with eight expressions, stickers for failure and end states, the receipt. `design/personality-app.html` adds the dark versions of the app screens and the face's rules. D1 records this in DESIGN.md and ui-craft. D2 and D1 come first; D3 to D9 then touch separate files and can run apart; D5 needs its TDD (D0) first.

<a id="d0"></a>
## D0 — TDD: resume first, sign in before the first swipe

- **Do:** `docs/journey/TDD.md`: a guest session (cookie) that holds an uploaded resume, its parsed profile and today's matches without a `User`; the resume deleted when not signed in within a day; at the first right swipe, the two standing questions and WhatsApp OTP sign-in, then the guest's resume, profile, answers and the swiped job move to the new or existing user and the application is enqueued. Security (rate limits on guest uploads, no PII in logs), storage via `lib/storage.ts`, ARCHITECTURE sections to change.
- **Design:** `design/journey.html` Onboarding; owner decisions of 5 Dec (WhatsApp number is the account).
- **Done when:** the TDD is written with the sections `docs/naukri/TDD.md` has, and the owner has approved it.
- Done 12 Dec: `docs/journey/TDD.md` v2 (guest = a `User` marked `guest` behind a hashed cookie, upload to code only; sign-in sheet with notice and pay before the first swipe; swept 24 h after upload; claim in phone verify). Owner approved §11's decisions 12 Dec; acknowledgements accepted automatically at the sheet (decision 8).

<a id="d1"></a>
## D1 — The journey's look in the app: tokens, type, the rules

- **Do:** `src/app/globals.css` (look B light: page white, `sun` fill, ink and muted as the prototype; dark kept), `src/app/layout.tsx` (Schibsted 400 to 900), the display utilities for the heavy headings, `docs/DESIGN.md` (a "Journey" section: what the prototype changed and why, owner 12 Dec), `.claude/skills/ui-craft/SKILL.md` (heavy display weights and orange in Wingman's lines allowed where the journey draws them).
- **Design:** `design/journey.html`; `design/personality-app.html` section 1.
- **Done when:** `/feed` and `/applications` show the white page and the new headings at 390 px and 1440 px, light and dark; `npm run typecheck && npm run lint` pass; ui-lint baseline rewritten in the same change.
- Done 12 Dec: look b light page white, sunk #f5f4f1, radii 12/24, deeper lift; type-banner/headline 900, heading 32/800, score 40/900 (globals.css); DESIGN.md "The journey", ui-craft note. Checked sign-in and /dev/ui at 390 and 1440, light and dark; /feed needs a sign-in, not checked.

<a id="d2"></a>
## D2 — Wingman's face: the mark with eyes, eight expressions

- **Do:** `src/components/brand/face.tsx` (`WingmanFace` with `expression`: idle, read, wow, wink, happy, side, think, sad, sleepy; sizes 28 to 76; blink, eyes follow the pointer, glance on touch, nothing moves under reduced motion), `src/components/brand/logo.tsx` and `src/components/patterns/top-bar.tsx`, `opening.tsx`, `site-header.tsx` (the logo gets the face), `/dev/ui` gallery entry.
- **Design:** `design/personality-app.html` section 1; `design/journey.html` Voice page.
- **Done when:** the gallery shows all nine expressions light and dark; the top bars and the site header show the face; reduced motion stops blink and scan; typecheck, lint, ui-lint pass.
- Done 12 Dec: components/brand/face.tsx + face.module.css (WingmanFace, FaceLogo; 9 expressions, pointer follow, glance on touch, reduced motion); face in opening LogoMark, site-header, public-nav, chrome footer; gallery section. face.tsx 0 ui-lint hits.

<a id="d3"></a>
## D3 — The landing page as the journey draws it

- **Do:** `src/app/page.tsx`, `src/components/site/landing.tsx`, `chrome.tsx`, `hero-deck.tsx`, `site-header.tsx`: Wingman's hello above "You've typed your name into enough job forms.", the face beside every section heading, the journey's copy for each section, the FAQ's first question, the closing face; the boards, demo and phone loops stay as they are.
- **Design:** `design/journey.html` Landing.
- **Done when:** `/` signed out matches the prototype at 1440 px and 390 px with no sideways scroll; eslint clean on the changed files; ui-lint gains no failure.
- Done 12 Dec: `/` rebuilt to journey.html Landing (hello bubble, face by every section head, prototype copy, edge-to-edge numbers, photo bands, closing face); hero phone loop with 6 real open jobs floating; checked 1440 and 390, light and dark, scrollWidth = viewport. site/hero.module.css (hello pop), public/landing/photo-*.jpg added. Interactive hero deck, blog row and sticky bar left the landing. Motion (owner, 12 Dec): site/motion.tsx, Framer only: sections and cards rise 12 px / 400 ms calm, 60 ms apart; face wow/wink on the start buttons; numbers count up; boards marquee; hero jobs drift; still under reduced motion.

<a id="d4"></a>
## D4 — Onboarding screens as the journey draws them

- **Do:** `src/app/onboarding/resume/*` (hello line, the upload with its two promises, the reading checklist with the scanning face), `src/app/onboarding/confirm/*` ("This is you?": four rows, That's me / Fix something), `src/components/patterns/daily-reveal.tsx` ("Checked N open jobs", the wide-eyed face, the count). Signed-in flow only; D5 moves it before sign-in.
- **Design:** `design/journey.html` Onboarding; `design/personality-app.html` section 3.
- **Done when:** a new test profile goes resume → reading → this is you → the count → feed with the journey's screens at 390 px, light and dark; typecheck, lint pass.
- Done 12 Dec: resume page: hello (face 92, only with no profile), upload with two promises, reading (scan band, 4 facts tick from GET /api/profile 0.6 s apart); confirm: "This is you?" 4 rows, That's me / Fix something (old editor), notice and pay kept as standing answers; daily-reveal: wow face, "Checked N open jobs", count 0→fits, best 4, Start swiping (arc removed). New `src/app/onboarding/journey.tsx`. Checked at 390 light and dark on the t12 test account (read mocked client-side; the count via a temp page: no daily set without the Vertex key); 0 ui-lint hits.

<a id="d5"></a>
## D5 — Resume first, sign in before the first swipe

Split in two (D0's TDD §10). D5a first; D5b builds on it.

<a id="d5a"></a>
## D5a — The guest and the claim

- **Do:** `prisma/schema.prisma` + `prisma/migrations/20261212000000_guest/migration.sql` (`GuestSession`, `User.createdVia` `guest`; by hand, `prisma migrate deploy` only), `src/lib/guest.ts`, `src/modules/guest/{index,store,claim,sweep,limits}.ts`, `src/app/api/guest/{resume,profile,answers}/route.ts`, `src/app/api/guest/route.ts` (DELETE), `src/app/api/auth/phone/verify/route.ts` (the claim), `src/lib/auth.ts` (Google `signIn` claim), `src/worker/handlers/guest.ts`, `src/worker/index.ts`, `src/worker/schedule.ts` (`guest-warm`, `guest-sweep`), `src/modules/jobs/warm.ts` and every other loop over users skipping guests, `config/rules.json` + `src/modules/governance` (`guestRules()`), `scripts/guest-test.ts`, `scripts/guest-pii-test.ts`; ARCHITECTURE §3, §4, §6.26 Y11, §7, §9, §11 (TDD §4.14). No pages.
- **Design:** `docs/journey/TDD.md` §3, §4.1–4.4, §4.6–4.13, §6, §7, §11.
- **Done when:** `guest-test` and `guest-pii-test` print PASS (TDD §7: the cookie finds the guest, `getCurrentUser` null and `/api/swipes` 401 for a guest, claim into a new and an existing number, the 24 h sweep removes every row and the `FileBlob`, a claimed user is never swept, the upload limits refuse); the loops skipping guests listed in the Done line; one guest's token cost measured; typecheck and lint pass.
- Done 12 Dec: guest-test (31 checks) and guest-pii-test PASS; one guest on gpt-4o-mini (prod is Vertex): read 1 call 234 in / 277 out (short fixture), 60 verdicts 7 calls 16,484 in / 2,198 out, 1 embedding 45; routes checked on the dev server (upload 200 + cookie, swipes/profile 401 to a guest, Start over removes user and file). Migration `20261212000000_guest` deployed; `modules/guest`, `lib/guest.ts`, `api/guest/*`, verify and `auth.ts events.signIn` claims, `guest-warm`/`guest-sweep`, `guestRules()`, `FeedBuild.judgeCap`.
  Loops over users: `warmFeeds` skips guests by query; never a guest by construction: `pushDailySets` (PushSubscription), WhatsApp nudge and drops (WhatsAppLink), `planReaderBuckets` (SiteConnection), `jobs/eval.ts` and landing (Swipe, Application), `learnFromSwipes` (a swipe), the reaper (by id); no admin or funnel loop over User or Profile exists.

<a id="d5b"></a>
## D5b — The screens signed out [x]

- **Do:** `src/proxy.ts`, `src/app/onboarding/resume/*`, `src/app/onboarding/confirm/*` (a guest viewer, "Start over", the count and the top cards view only, the sheet), `src/components/patterns/sign-in-sheet.tsx`, `src/app/privacy/page.tsx` (the guest paragraph); ARCHITECTURE §6.1.
- **Design:** `docs/journey/TDD.md` §4.5, §4.6, §5; `design/journey.html` Onboarding and the sign-in sheet.
- **Done when:** the TDD §7 manual run on the dev server with a test number: signed out, upload → this is you → the count and cards → Start swiping → the two answers → the code → the deck signed in, a right swipe on the mock job applies; the same number in a second browser moves into the account; screenshots at 390 px light and dark; typecheck and lint pass.
- Done 12 Dec: dev run with the test number (code put in by the app's own issueCode, nothing sent): upload 200 (27 s read) → this is you → 61 fit, top 4 (set unbuilt, fallback at 20 s) → sheet 30 d / 18 L → wrong code "4 tries left" → claim new (phone_web, isTest, no GuestSession) → /feed; React mock job submitted 07:28; second guest, 60 d / 22 L: existing move, 2 applications kept, guest gone. Limit, expired, Start over, 1280 sheet checked.
  New `api/guest/matches` + `jobs/daily.ts guestMatches`, `GET api/guest/profile`, `lib/guest-gate.ts`, `patterns/sign-in-sheet.tsx`, `onboarding/confirm/guest-flow.tsx`; the claim puts the verified number on a profile with none; landing, header and closing "See jobs that fit me" → upload; privacy paragraph in `content/legal/privacy.md`.

<a id="d6"></a>
## D6 — The feed talks: Wingman's line, the reactions, the end of the list

- **Do:** `src/components/patterns/job-card.tsx` (Wingman's line with the form's field count; side-eye at 30 or more), `agent-toast.tsx` (the reaction by score: wide eyes 85+, wink 80 to 84, happy; side-eye on Skip), `src/app/(app)/feed/swipe-deck.tsx` end states (the sleepy sticker, "Me after reading N jobs for you").
- **Design:** `design/journey.html` Feed; `design/personality-app.html` sections 4 and 10.
- **Done when:** swiping on a test profile shows the line and each reaction; the end of the list shows the sticker; 390 px and 1440 px, light and dark.
- Done 12 Dec: card as journey Feed (via board · age, one place line, fit, Wingman's bubble; parts bar dropped), field count from Job.questions (feed SQL `formFields`, Rubrik 17), side-eye at 30+; toast reactions wow/wink/happy, side on Skip, 2.2 s; sleepy end with DailySet stats.read (78,816). Test profile at 390/1440, light/dark, no console errors.

<a id="d7"></a>
## D7 — Applying and Sent: the scanning face, the counts, the line, the receipt

- **Do:** `src/components/patterns/agent-status.tsx` (scanning face, steps with where each answer came from), `src/components/sent-celebration.tsx` ("Sent.", fields filled and "0 typed by you" from `Application.fields` sources, one line about the form from a fixed list, the receipt), a shared `src/components/patterns/receipt.tsx`.
- **Design:** `design/journey.html` Sent; `design/personality-app.html` sections 5 and 6.
- **Done when:** a mock-form application on a test profile shows the scanning face while filling and the Sent screen with its real counts and receipt.
- Done 12 Dec: a real run on `/mock/greenhouse` (test profile, local worker) showed the reading face and live steps while filling, then the Sent screen on its own: 13 fields, 0 typed, the line, the receipt (ref WM-5T02OF, no board number on the mock); 390 and 1440, light and dark. `lib/receipt.ts` (counts, reference, line), `patterns/receipt.tsx`, `sent-celebration.tsx` (SentScreen; toast tap opens it), `agent-status.tsx` (face, LiveSteps), receipt in `api/applications/[id]`.

<a id="d8"></a>
## D8 — The application page: the receipt (L3), and the stickers for Needs you and Didn't go through

- **Do:** `src/app/(app)/applications/[id]/page.tsx`, `src/components/patterns/detail.tsx` (the receipt from D7 at the top of a sent application; reference from the `submit` event's confirmation text, else the application id; screenshots behind "See the form as sent"; `FailureCard` becomes the sad sticker with the reason; Needs you gets the thinking sticker), `application-row.tsx` (dashed "Didn't go through").
- **Design:** `design/journey.html` Applications; `design/personality-app.html` sections 7 to 9; replaces L3.
- **Done when:** L3's Done when, plus a failed and a needs-input application show their stickers; light and dark.
- Done 12 Dec: the sent run's page leads with the receipt (real counts and time), screenshots behind "See the form as sent"; in progress shows none; a failed one has the dashed sad sticker and dashed row, a needs-input one the think sticker; 390 and 1440, light and dark. `applications/[id]/page.tsx`, `patterns/detail.tsx` (FailureCard), `application-row.tsx`.

<a id="d9"></a>
## D9 — Pro: the sleepy ask, paying, Pro is on

- **Do:** `src/components/pro/upgrade-sheet.tsx` (sleepy line, Free and Pro side by side, the same safety rules line, "Wait for 5:30 am"), `src/app/(app)/pro/page.tsx`, `pro-return.tsx` ("Pro is on", the wink, the job that hit the limit goes out).
- **Design:** `design/journey.html` Pro ask and Pro; `design/personality-app.html` section 11.
- **Done when:** on a test profile at the daily limit the sheet shows as drawn; the pay page and return match; light and dark.
- Done 12 Dec: upgrade-sheet.tsx (sleepy line, Free 12 / Pro 120 side by side, same-rules line, next 3 matches, "Wait for 5:30 am"; Keep applying → /pro); /pro with no state is the pay page (plan, today, renewal, then checkout), pro-return.tsx "Pro is on" (wink, pass 12 → 120, the waiting job and "Send it to … now"); pending/failed/closed get the face. Checked at 390 px light and dark on a dev harness (no sign-in): no console errors but the harness's own 401; ui-lint 0, eslint clean. Billing modules untouched.
