# Onboarding on WhatsApp, and the phone number as the account — technical design (Phase Y, Y10–Y16)

Version 2, 5 Dec 2026 (version 1, the same day, kept Google sign-in beside the phone). The owner asked on 5 Dec for users to do as much as possible from WhatsApp with as little interaction as possible, and pointed at Backdoor AI (backdoorai.app), which onboards entirely in the chat. The same day they decided how identity works (§11): **the phone number is the account**. A message from a number proves the sender has it, so a person who starts in the chat is never sent a code. On the web, a person signs in by typing their number and the code we send them **on WhatsApp**, and that one step also links WhatsApp. Later the same day the owner made this the only way to sign in (D5): Google sign-in is retired after a 30-day move for existing users, and the email is only what goes on forms, never part of identity. ARCHITECTURE stays the source of truth: each task below copies its decision into §6.26 (WhatsApp) and §11 (env) in the same change.

The shape in one line: **a stranger's "hi" becomes an onboarding conversation, not a pointer to the website.** The conversation is a fixed sequence of steps with buttons and lists (not the model), whose answers are saved where the web onboarding saves them, and it ends with the first job cards in the chat. What changes is identity (the number is the only sign-in, and Google is retired), the stranger path in `inbound.ts`, a resume read from a WhatsApp document, and a phone-code sign-in on the web.

---

## 1. Goals and non-goals

**Goals**
- G1. A person taps our `wa.me` link, says "hi", and about 3 minutes later has a profile, the standing answers our forms need, and their first job card in the chat. It takes one typed message (their current CTC), one file (the resume) and taps for everything else.
- G2. No form, no website and no sign-in for a chat-first user. The number they write from is their identity.
- G3. On the web, "Sign in with your WhatsApp number": they type the number, a 6-digit code arrives on WhatsApp, and typing it signs them in. A new number gets an account; a known number gets its account. It is the only way to sign in (D5): Google sign-in is kept for 30 days only so existing users can add their number, then removed.
- G4. One account per person: the number. A chat-first user who opens the web with their number sees the same profile. An existing Google user adds their number once (S4) and signs in with it from then on. The email is form data (`Profile.email`, not unique): two accounts may give the same email, and there is nothing to merge.
- G5. Every answer a form needs is the user's own (CLAUDE.md hard rules): pay and notice are asked, never drafted; citizenship and acknowledgements are asked; relocation and sponsorship are guessed per job from citizenship (guess and send, `modules/apply/abroad.ts`, `sponsorship.ts`), exactly as for web users.
- G6. Onboarding resumes where it stopped. The next step is worked out from what the database already holds, so a person who leaves after the resume and writes again two days later picks up at the first missing answer. A web user who already answered something is not asked again in the chat.
- G7. Personal data rules hold: the resume is stored only through `lib/storage.ts`; the number only in `WhatsAppLink.phone`; no resume text, email, number or code in any log, event or stored message; the email is shown masked in the chat.

**Non-goals**
- Reading a LinkedIn URL. Backdoor accepts one; we would have to fetch someone's LinkedIn page, which our sources rule does not allow (CLAUDE.md: only the user's own profile, through their own signed-in account). The resume step points to LinkedIn's own "Save to PDF" instead.
- A profile without a resume file. Forms upload a resume; a profile that cannot apply would only delay the moment the user finds that out (default D7, §11).
- Voice notes and photos of a resume. A voice note gets the help line; a photo gets "send it as a PDF".
- SMS codes. Codes go on WhatsApp only (owner, 5 Dec). A number that is not on WhatsApp cannot sign in; SwipeApply needs WhatsApp.
- The model in onboarding. Every onboarding message is code; free text there is read by rules. Pay, notice and the rest are sensitive (CLAUDE.md), and a fixed sequence is faster to tap than a chat.
- Editing the whole profile in the chat (skills, experience, education). The web's Account and Profile screens keep that; the chat covers the onboarding answers and a resume replacement.
- Marketing funnels (click-to-WhatsApp ads, referral codes). Later, with marketing.

---

## 2. Facts the design rests on (research and code, 5 Dec 2026)

Sources in §12.

1. **Meta tells us the sender's number and WhatsApp profile name.** Every inbound message carries `from` (the sender's WhatsApp id, the number in digits) and `contacts[].profile.name` (the name the user set in WhatsApp). The Cloud API delivers only messages sent from that number's own device, so a message is proof that the sender holds the number. This is why a chat-first user needs no code (owner, 5 Dec).
2. **A user's message opens the 24-hour service window.** Everything onboarding sends while the user is answering (text, reply buttons, lists) is free-form inside that window, needs no Meta review and is not a template. Only messages *we* start outside a window need an approved template. Onboarding needs no new template. The **web sign-in code does**, because we send it first (fact 4).
3. **Interactive limits:** reply buttons up to 3, titles 20 characters; a list up to 10 rows, row title 24 and description 72 characters, button label 20; body 1,024 characters. There are 14 tracks (`modules/jobs/functions.ts TRACKS`), so a track list shows the suggested ones first and at most 9 others, and the 10th row is "Other (type it)".
4. **Authentication templates** are Meta's category for one-time codes. The body is fixed by Meta ("*{{1}}* is your verification code.", with an optional "For your security, do not share this code." and an optional expiry footer "This code expires in N minutes."), and they have a **Copy code** button. One-tap and zero-tap autofill need an Android app signature, which we don't have, so we use Copy code. They are priced as authentication (about ₹0.115 a delivered message in India on the card reported for July 2026; Y11 checks it against Meta's rate card). They count toward the business-initiated limit of 250 unique users a day until business verification (WhatsApp TDD §2 item 5). A send to a number with no WhatsApp account fails with error 131026.
5. **Media download is two calls with our token.** An inbound `document` carries `document.id` (the media id), `mime_type`, `sha256`, `filename` and an optional `caption`. `GET https://graph.facebook.com/<version>/<media-id>` with `Authorization: Bearer <token>` returns `{ url, mime_type, sha256, file_size }`. A `GET` on that `url` with the same header returns the bytes. The URL lasts about 5 minutes, and the media stays fetchable for 30 days. WhatsApp allows documents up to 100 MB. Our web upload caps at 5 MB and accepts only a PDF that starts with `%PDF` (`src/app/api/profile/resume/route.ts`), and we keep the same limits.
6. **Our webhook drops the media id today.** `webhook.ts parseMessage` turns a document into `{ kind: "document" }` with no id, mime or size, so Y13 extends the parser. `client.ts` has no media call; it is the only reader of `WHATSAPP_ACCESS_TOKEN`, so the download goes there.
7. **The resume pipeline needs an email or a Google name to save.** `parseResumePdf(bytes)` extracts the text and the model reads it (a few seconds to about 20). `saveParsedResume` stores the file at `resumes/{userId}/resume.pdf` through `storage.put` and upserts the `Profile`. It falls back to the Google account's name and email, and refuses with `no_name` when either is still empty. A phone-first user has neither, so Y10 changes that fallback (§4.3).
8. **`User.email` is required and unique** (`prisma/schema.prisma`), and the Auth.js Prisma adapter's user type has a string email. Making it nullable would touch every reader of `session.user.email`. A placeholder in the reserved `.invalid` domain keeps the column and the adapter as they are.
9. **Auth.js v5 runs with database sessions** (`src/lib/auth.ts`, `session: { strategy: "database" }`, `next-auth` 5.0.0-beta.32). A session is a `Session` row plus the cookie `authjs.session-token` (`__Secure-authjs.session-token` over HTTPS; `@auth/core/lib/utils/cookie.js`). A route of ours can sign a user in by creating that row and setting that cookie the way Auth.js does, and `auth()`, `getCurrentUser()`, the proxy and sign-out then work unchanged. The Credentials provider would not do: Auth.js supports it only with JWT sessions.
10. **The web onboarding's answers.** The questions screen (`src/app/onboarding/questions`) and the confirm screen save `current_ctc`, `expected_ctc`, `notice_period` (days, "0" for immediate), `employment_type`, `preferred_location` (India, US, Other), `citizenship`, `relocate_outside_home`, `sponsorship_outside_home` and `accept_acknowledgements` through `PUT /api/answers` with `source = user`. The confirm screen saves `Profile.tracks`, which stay empty until the user confirms them (`tracksOf` suggests them from the title and skills). `accept_ai_essays` has not been asked in onboarding since 30 Oct: essays are drafted unless the user says No on the Answers page (`modules/apply/essay.ts`).
11. **A new user's first feed** is `buildBrief` then `listFeed(..., { warm: true })` then `ensureDailySet`, which is the loop body of `modules/jobs/warm.ts warmFeeds`. The model's fit verdicts are the slow part. Its time for a brand-new user is not measured, so Y15 measures it and the copy allows for it (§4.6).
12. **The chat already has what comes after onboarding:** the deck and cards (`conversation.ts`, `cards.ts`), Apply through `swipeRight`, questions in the chat (Y4), consent and pace (Y5), the agent (Y6) and fresh drops (Y9). Inbound jobs run one at a time per sender (`enqueueWhatsAppInbound`, group = `phoneKey`, `groupConcurrency: 1`).

---

## 3. Options and decision

**Identity for a chat-first user**

| Option | What it is | Verdict |
|---|---|---|
| **A. The number is the account** | A User made from the number on the first tap; `WhatsAppLink` holds the number; the web signs in with a WhatsApp code | **Chosen (owner, 5 Dec)** |
| B. Chat first, Google at the end | Onboard in the chat, and sign in with Google once to open the web | Adds a website step for the people who most want to avoid one |
| C. Magic link in the chat | Writing "app" sends a one-time link that signs in | Fine inside the chat, but no way back in from a new laptop without the phone at hand; kept in reserve (§9) |
| D. Email magic link | Auth.js Email provider | Needs an email sender we don't run, and the email is the thing we're least sure of |

**Web sign-in with a number**

| Option | Verdict |
|---|---|
| **A. Our own route that checks the WhatsApp code and creates an Auth.js database session** | **Chosen**: database sessions stay, and so do `auth()`, the proxy and sign-out |
| B. Auth.js Credentials provider | Needs JWT sessions, which would change every session read and the proxy's profile flag |
| C. An OTP vendor (Twilio Verify, MSG91) | A second vendor for something Meta's authentication template does; SMS is out (owner) |
| D. Keep Google beside the phone | Two identities per person, one found by email and one by number, and a merge flow to join them (version 1). Retired by the owner on 5 Dec (D5) |

**The onboarding conversation**

| Option | Verdict |
|---|---|
| **A. A fixed sequence of steps, each one message with buttons or a list, the next step worked out from the database** | **Chosen**: fastest to tap, nothing sensitive reaches a model, resumable, shared with the web |
| B. The Y6 agent asks the questions | Free text everywhere, a model call per answer, and a model would see pay and notice |
| C. A WhatsApp Flow (one multi-screen form) | One tap opens a form, but it's a form (owner: "we don't want the user to type so many things"), the resume can't go in it, and Flows need their own review and JSON |

**Decision.** In the worker, `inbound.ts` sends a message from an unknown number to `onboard.ts`. The first message welcomes them and asks for consent. A tap on **Get started** creates the User (with a placeholder email), the `WhatsAppLink` (`source = chat`, `consentAt`) and a profile flag for test numbers. From then on the link is in `mode: "onboard"`, and every message goes to `onboardStep` until the steps are done, when the first cards are sent and the mode becomes `deck`. The resume is read in a new `whatsapp-resume` job, so the chat keeps asking pay and notice while the model reads. On the web, `/sign-in` gets "Continue with your WhatsApp number" (`/api/auth/phone/start` and `/verify`). The same code also links a number from Account, next to the Join code, which keeps working.

---

## 4. Architecture

### 4.1 Components

1. **Stranger path** (`inbound.ts`, changed). Today an unknown number gets one `copy.stranger` line a day. Now it goes to `onboard.ts startOrContinue`. A `Join <code>` message is still read first, so web-first users link exactly as before.
2. **Onboarding** (`modules/whatsapp/onboard.ts`, new). This is pure given a store and senders, like `conversation.ts`. `nextStep(facts)` returns the first missing step (§4.4). `ask(step)` builds the message (`copy.ts`, `cards.ts`). `answer(step, message)` reads a tap or text with rules (`onboard-parse.ts`: CTC, email, country, track names) and saves it.
3. **Phone identity** (`modules/whatsapp/identity.ts`, new). `createPhoneUser({ phone, name, source, isTest })` makes the User (`createdVia`, placeholder email), the link and, for a test number, an empty test flag kept until the profile exists (§4.8). It also has `isPlaceholderEmail(email)`.
4. **Resume intake** (`client.ts downloadMedia`, `worker/handlers/whatsapp-resume.ts`, new). The download checks the type and size, then `ingestResume(userId, bytes, { emailLater: true })`. The result goes back to the conversation as an internal message in the user's inbound group (§4.2).
5. **Phone codes** (`modules/whatsapp/phone-code.ts`, new). This module makes, sends and checks a 6-digit code (`PhoneCode` rows, hashed) for three purposes: `signin`, `link` (an existing Google user adding their number) and `change` (a new number). It also makes the one-time chat sign-in link (`chatlink`), the fallback when codes can't be sent. The code goes out in the `swipeapply_code` authentication template through `client.sendTemplate`.
6. **Session minting** (`src/lib/phone-session.ts`, new, web only). It creates the `Session` row and sets the Auth.js cookie. Only `/api/auth/phone/verify` and the chat sign-in link's route (`/api/auth/phone/chat`) call it.
7. **Web UI.** `/sign-in` has only the number and code screens, plus, for the 30 days of the move, "Signed up with Google before?". After a Google sign-in, a user with no number gets the one-screen `/add-number`. Account's WhatsApp card shows the number, "Change number", "Stop messages" and "Delete account". There is no Unlink, because the number is the account.
8. **First cards** (`worker.ts`, `modules/jobs/warm.ts warmUser`, extracted from `warmFeeds`). The user's feed starts building the moment the tracks are confirmed, and the last step sends the first card, or sends it when the feed is ready.

### 4.2 Queues (pg-boss)

| Queue | Payload | Who sends | Who works | Notes |
|---|---|---|---|---|
| `whatsapp-inbound` (exists) | `{ from, kind, text?, payload?, mediaId?, mime?, size?, name?, wamid }`, or `{ internal: "resume_read" \| "resume_failed" \| "feed_ready", userId, failure? }` | webhook; `whatsapp-resume`; `warmUser` | worker | Group = `phoneKey`, `groupConcurrency: 1`: the internal events are serialised with the user's own messages, so only one writer touches `WhatsAppLink.state` at a time (this closes, for onboarding, Y4's known gap of the send job and an inbound message writing state together). `deleteAfterSeconds` 3600, as now. |
| `whatsapp-resume` (new) | `{ userId, mediaId, group }` | `onboard.ts` (and a linked user's document, §4.5 S3) | worker | `retryLimit` 1, `expireInSeconds` 120 (the media URL lasts 5 minutes; a retry fetches a fresh one from the media id). One per user at a time (`singletonKey` userId). |
| `whatsapp-warm` (new) | `{ userId, group }` | `onboard.ts` when the tracks are saved | worker | `warmUser(userId)`, then the internal `feed_ready`. `singletonKey` userId, `expireInSeconds` 900. |

The phone-code send runs in the web route itself (one Graph call, about 300 ms). A queue would make the person wait for the worker before the code arrives, and if the worker were down nobody could sign in.

### 4.3 Data model and migration

```prisma
model User {
  // ... unchanged ...
  /// How the account was made: google | whatsapp (Get started in the chat) | phone_web (a code on /sign-in for a new number).
  createdVia String @default("google")
}

model WhatsAppLink {
  // ... unchanged ...
  /// join (the Account card's code) | chat (Get started) | phone_code (a WhatsApp code on the web: sign-in or Link)
  source    String    @default("join")
  /// The tap on Get started, or the moment a web code was verified under the consent line. Null for a Join link,
  /// where the user's own Join message is the consent (WhatsApp TDD 4.8).
  consentAt DateTime?
}

/// Y11: a one-time code sent on WhatsApp (signin, link, change) or a one-time chat sign-in token (chatlink). Never the number,
/// never the code: phoneKey is the HMAC of the number (state.ts), codeHash the HMAC of the code with PHONE_CODE_SECRET.
model PhoneCode {
  id        String    @id @default(cuid())
  phoneKey  String
  purpose   String              // signin | link | change | chatlink
  userId    String?             // link, change: the signed-in user asking; chatlink: the user it signs in
  codeHash  String
  expiresAt DateTime            // signin, link, change: 10 minutes; chatlink: 15 minutes
  attempts  Int       @default(0)
  usedAt    DateTime?
  createdAt DateTime  @default(now())
  @@index([phoneKey, createdAt])
}
```

Migration `20261206000000_whatsapp_onboarding`: additive (two columns with defaults, two nullable or defaulted columns, one table). It is written by hand and applied with `prisma migrate deploy` only, never with a shadow of the real database (the 10 Oct wipe). Existing users read `createdVia = google` and their links `source = join`, which is true for all of them today.

**The placeholder email.** A phone-made User gets `phone-<uuid>@users.swipeapply.invalid` (`identity.ts placeholderEmail()`, a random UUID, so it never collides and says nothing about the number). The rest of the code must never show it, send it to a form or treat it as real:
- `saveParsedResume` uses the account email as a fallback only when `!isPlaceholderEmail(email)`. With `{ emailLater: true }` (phone users) a resume without an email still saves, with `Profile.email = ""`, and the onboarding email step fills it.
- The runner refuses before the browser opens when `Profile.email` is empty or a placeholder (`governance.check('submit')` gets the rule `profile_email_missing`, which writes a `block` event). Onboarding means this never happens, but the rule makes it impossible.
- Account shows "No email yet" instead of the placeholder until onboarding fills `Profile.email`. `User.email` stays the placeholder for phone-made users (nothing reads it once Google is gone); existing users keep theirs.

**The conversation state** (`WhatsAppLink.state`, Zod in `state.ts`; no schema change):

```
mode: "onboard"
onboard: {
  asking: StepKey | null,          // the question on screen; null while waiting on the resume or the feed
  misses: number,                  // replies that did not fit this question (0, 1; the second restates and points to help)
  resume: "waiting" | "reading" | "read" | "failed",
  failure?: "not_pdf" | "too_big" | "read_failed" | "download_failed",
  tracks?: string[],               // the picks so far while "Change" is open
  startedAt: ISO, remindedAt?: ISO
}
```

Nothing personal goes in the state: no email, no answer, no resume text. Answers go straight to `Answer` (`modules/answers upsert`, `source = user`) and the email and tracks to `Profile`.

### 4.4 Conversation states and the steps

The steps in order. `nextStep(facts)` returns the first one that is not done, where `facts` is read fresh each message (one query: the link, the profile's `resumeKey`, `email`, `tracks`, `country`, and the keys of the user's `source = user` answers).

| # | Step | Done when | Message (copy in §5) | Input |
|---|---|---|---|---|
| 0 | `consent` | `WhatsAppLink` exists (`consentAt` or a Join) | W1 welcome | [Get started] [How it works] |
| 1 | `resume` | `Profile.resumeKey` set, or `onboard.resume` is `reading` | W3 send your resume | a PDF document |
| 2 | `notice_period` | answer `notice_period` | Q1 | list: Immediately, 15, 30, 60, 90 days, More (type the days) |
| 3 | `current_ctc` | answer `current_ctc` | Q2 | typed ("12 LPA", "850000", "12.5 lakh"), or [I'm a fresher] (saves "0") |
| 4 | `expected_ctc` | answer `expected_ctc` | Q3 | [+20% · x LPA] [+30% · y LPA] [Type it], computed from step 3 when it reads as a number of lakhs; typed otherwise |
| 5 | `email` | `Profile.email` set and not a placeholder | Q4a confirm masked / Q4b type it | [Yes] [Use another] or typed |
| 6 | `tracks` | `Profile.tracks` non-empty | Q5 | [Looks right] [Change]; Change: a list, then [That's all] [Add another] |
| 7 | `preferred_location` | answer `preferred_location` | Q6 | [India] [India + US] [Anywhere] |
| 8 | `citizenship` | answer `citizenship` | Q7 | [<home country>] [Another country] (then typed) |
| 9 | `accept_acknowledgements` | answer `accept_acknowledgements` | Q8 | [Yes, accept them] [No, ask each time] |
| — | done | all of the above | W8, then the first card | — |

Why this order. Steps 2–4 need nothing from the resume, so they are asked while `whatsapp-resume` reads it (about 15 s; the three answers take a person about 30 s). Steps 5–6 need the parse. When the tracks are saved, the feed starts building in `whatsapp-warm`, and steps 7–9 (about 30 s of taps) cover the build. Location comes right after tracks because it gates the feed.

**Not asked** (decision D8, §11): `employment_type` (the feed shows all kinds; the web still asks it, and the Answers page keeps it), `relocate_outside_home` and `sponsorship_outside_home` (guessed per job from citizenship and the job's country: CLAUDE.md "a per-job authorization, sponsorship or relocation question nothing settles is guessed"), and `accept_ai_essays` (not asked on the web since 30 Oct; "don't write essays for me" in the chat later goes to the agent's settings, a follow-up outside these tasks).

**A web user who already answered** a step skips it, because the facts come from the same tables. A web-first user who links by Join and has a profile is never in `onboard` mode. A user who signed in on the web with a new number and stopped before the resume, then writes "hi", starts at step 1.

**Transitions inside `mode: "onboard"`:**
- A tap or a text that fits `asking`: save, `misses = 0`, ask `nextStep`. If the next step needs the parse and `resume = reading`, send W5 ("Still reading your resume") and set `asking = null`. The internal `resume_read` asks it.
- A text that doesn't fit: the first time, the question is restated with what it expects (`misses = 1`). The second time, W10 (help) and the question again.
- **Consent words always go first** (`consent.ts`, as for linked users): `stop` → `confirm_stop` → stopped. The link and the partial profile are kept; the user's next message continues onboarding where it stopped.
- `help` → W10. `app` or `login` → W11 (a one-time sign-in link to the web, which also works for a user who has finished onboarding). `reset` from a number in `WHATSAPP_TEST_NUMBERS` deletes the user (§4.8). The agent is never called in this mode.
- The internal `resume_read`: `resume = read`, ask `nextStep` when `asking` is null. `resume_failed`: `resume = failed`, send the failure line (W6a to W6d) and set `asking = resume`, so the next document is read. Questions already answered stay answered.
- The internal `feed_ready`: if every step is done and no card has gone, send the first card (W8b) → `mode: "deck"`.
- Done: W8a and the first card from today's set if `ensureDailySet` has one, else W8c ("Finding your jobs") and the card follows on `feed_ready`. The mode becomes `deck` (or `idle` while waiting). From here on it is the normal chat, Y3 to Y9.
- **Silence.** Two hours after the last message with a step open, the nudge sends one free-form reminder (W9) with the pending question, inside the window, at most once per onboarding (`remindedAt`). Nothing is sent after the window closes, so no template is needed. Writing again resumes.

### 4.5 Sequences

**S1. Chat-first onboarding (Y14, Y15)**
1. The person taps `wa.me/<number>?text=Hi` and sends it. Meta → webhook → the message row (the `kind`, never the text) → `whatsapp-inbound` (with `contacts[].profile.name` as `name`, transient).
2. Worker → `handleInbound`: not a Join; `findLinkByPhone` finds none → `onboard.startOrContinue`. If no link exists yet: rate check `wa-welcome:<phoneKey>` (3 a day) → W1 with [Get started] [How it works]. No row is created for a "hi" alone, so a stranger who never taps leaves nothing but the 24-hour message row.
3. Tap Get started → global check `whatsapp_signups_per_day` (W12 when it's full) → `createPhoneUser({ phone, name, source: "chat", isTest: testNumbers().includes(phone) })` in one transaction: `User { email: placeholder, name, createdVia: "whatsapp" }` and `WhatsAppLink { phone, source: "chat", consentAt: now, lastInboundAt: now, state: onboard }`. If the number got linked by someone else in the meantime (unique `phone`), the insert fails and the message is handled as a linked user's. Funnel `whatsapp_onboard_start` → W3.
4. Document → `onboard.answer(resume)`: the mime is `application/pdf` (else W6a) and the `size` is at most 5 MB (else W6b, size from the webhook; the download checks again) → `resume = reading` → enqueue `whatsapp-resume` → W4 ("Got it, reading it") and Q1 at once.
5. `whatsapp-resume`: `client.downloadMedia(mediaId)` → the bytes (size and `%PDF` checked) → `ingestResume(userId, bytes, { emailLater: true, nameFallback: user.name })` → stored at `resumes/{userId}/resume.pdf` through `storage.put` → `enqueuePrescan(userId, "resume")` → internal `resume_read` (or `resume_failed` with the failure) into the user's inbound group. The bytes live only in memory, and nothing about the file is logged except its size bucket and the failure kind.
6. Q1 to Q3 are answered → `upsert` with `source = user` and the question's words. Q4 (the email from the parse, masked) → Yes → `Profile.email` confirmed. Use another → typed and validated → saved. Another account giving the same email changes nothing (S5).
7. Q5: the tracks from `tracksOf(profile)` → Looks right → `Profile.tracks` saved (the same write the confirm screen makes, through `modules/profile`) → enqueue `whatsapp-warm`. Q6 to Q8 answered.
8. Done → `ensureDailySet` already built → W8a and the first card, `mode: "deck"`. Otherwise W8c, and `feed_ready` sends W8b and the card. Funnel `whatsapp_onboard_done` with the seconds since `startedAt`.

**S2. Web sign-in with a number (Y11, Y12)**
1. `/sign-in` → "Continue with your WhatsApp number" → number (default +91) → `POST /api/auth/phone/start { phone }`.
2. Route: `normalizePhone` (the E.164 helper in `state.ts`) → the country is in `phone_signin_countries` (else 400 `country`) → rate limits (§4.8) → `phone-code.ts issue("signin", phone)`: 6 random digits, `PhoneCode { phoneKey, codeHash, expiresAt: +10 min }`, earlier open codes for that key and purpose closed → `client.sendTemplate(swipeapply_code, [code], copy-code button)` → 200 `{ sent: true, resendIn: 30 }`. A 131026 is 422 `not_on_whatsapp`. The same answer goes out whether or not the number has an account.
3. `POST /api/auth/phone/verify { phone, code }` → the newest open `PhoneCode` for `phoneKey(phone)` and `signin` → `attempts < 5`, not expired, constant-time compare → `usedAt` set (in one `updateMany` where `usedAt` is null, so a code works once).
4. `findLinkByPhone(phone)`: a link → its user. None → `createPhoneUser({ source: "phone_code", createdVia: "phone_web", isTest })` with `consentAt = now` (the screen's consent line, §5). The window is not opened, because the user has not written to us.
5. `phone-session.ts createSession(userId)` → a `Session` row (a 32-byte random token, 30 days, as Auth.js's default `maxAge`) and the cookie (`__Secure-authjs.session-token` over HTTPS, else `authjs.session-token`; `httpOnly`, `sameSite: lax`, `path: /`) → 200 `{ next: hasProfile ? "/feed" : "/onboarding/resume" }`.
6. A new web user onboards on the web as today. Its resume step offers "Or finish on WhatsApp" (`wa.me` with "Hi"), and the chat starts at the first missing step (G6).

**S3. A linked user sends a document (Y13)**
A linked user who is not onboarding and sends a PDF gets "Replace your resume with this one?" [Replace] [No]. Replace → `whatsapp-resume` with `emailLater: false` (the merge rules of `saveParsedResume`: the user's own details and answers stay) → "Updated your resume." This takes over the old Y8 (§10).

**S4. An existing Google user adds their number (Y12, Y16)**
For the 30 days after `PHONE_SIGNIN` goes on, `/sign-in` keeps "Signed up with Google before? Sign in once to add your number". After that Google sign-in, a user with no `WhatsAppLink` lands on `/add-number`, and Account's card offers the same: number → `POST /api/whatsapp/link/code { phone }` (purpose `link`, `userId` = the session's) → code on WhatsApp → `POST /api/whatsapp/link/verify { phone, code }` → `claimLinkByCode`. This makes the same checks as `claimLink`. A number linked to another user, a phone-made account included, is refused (409 `number_in_use`: "This number already has its own SwipeApply account"); with 19 users today, the owner joins such a pair by hand. A test profile needs a test number. `source = phone_code`, `consentAt = now`. From then on the user signs in with the number. The 2 users already linked by Join can sign in by number on day one. On the last day (`GOOGLE_SIGNIN_UNTIL`) the Google provider is removed from `src/lib/auth.ts`, and a user who never added a number is helped by hand (6 users were active in the 30 days to 5 Dec). The Join link stays on the card during the move; it needs no template.

**S5. The email is form data (D5, §11)**
The email step saves what the user confirms or types to `Profile.email`, which is not unique. Another account giving the same email changes nothing: the email is where employers write, not who the user is, so there is no check and nothing to merge. A typo costs the user employers' replies, so the chat shows the email masked for a Yes, and Account lets them change it.

**S6. Change number, and a lost phone (Y16)**
Account → "Change number" → the new number → a code to it (purpose `change`, `userId` = the session's) → verify → `WhatsAppLink.phone` becomes the new number (refused when it already has an account), `lastInboundAt` cleared (the new number has opened no window), and the old number is gone. A user who lost the old phone and cannot sign in is helped by hand: the owner checks who they are and runs `scripts/change-number.ts` (a small later script, not in these tasks). Unlink is replaced by "Stop messages" (`optedOutAt`, as STOP) and "Delete account".

### 4.6 Speed: where the 3 minutes go

Target: at most 3 minutes from the first "hi" to the first card, median, for a person who answers at once. Y15 measures it (`whatsapp_onboard_done.detail` = seconds; the report prints the median and p90).

| Stretch | Expected | Covered by |
|---|---|---|
| hi → W1 → Get started → W3 | 10 s | — |
| Finding and sending the PDF | 30–60 s | the LinkedIn tip for people without one |
| Parse (download + text + model) | 10–20 s | Q1 to Q3 asked meanwhile |
| Email and tracks (2 taps) | 10 s | — |
| Feed build for a new user | unknown (fact 11) | Q6 to Q8 asked meanwhile; W8c if still building |
| Location, citizenship, acknowledgements (3 taps) | 20–30 s | — |

If Y15 finds the first build takes longer than a minute after the last tap, the fallback is to send the best cards from the unjudged ranked list first (the `degraded` feed that `ensureDailySet` does not store) and let the daily set replace them. That is decided in Y15 with numbers, not here.

### 4.7 Checks and pace

New rules in `config/rules.json`, read by `modules/governance whatsappRules()` and a new `phoneCodeRules()`:

| Rule | Default | Meaning |
|---|---|---|
| `whatsapp_signups_per_day` | 200 | Get started taps that create a user, all numbers, rolling 24 h. Past it W12, and no user is made. It protects the model budget (a resume parse and a feed build per signup) and keeps us under the 250-a-day business-initiated limit once their first drops go out. |
| `whatsapp_onboarding_reminders` | 1 | free-form reminders per onboarding, inside the window only |
| `phone_codes_per_number` | `{ "per15min": 3, "perDay": 6 }` | sends to one `phoneKey` |
| `phone_codes_per_ip_per_hour` | 20 | sends from one client address (`x-forwarded-for` first hop, as `lib/rate-limit.ts` keys elsewhere) |
| `phone_code_attempts` | 5 | wrong codes before a code is dead |
| `phone_signin_countries` | `["91"]` | country codes a code may be sent to; widening it is a rule change, not a deploy |

The rate limits use `lib/rate-limit.ts` (`RateEvent` rows) with keys `phone-code:<phoneKey>` and `phone-code-ip:<hash of the address>`, never the number or the address itself. The apply rules don't change: the first card's Apply is `swipeRight` with every check. The existing `whatsapp_*` pace rules apply from the moment onboarding ends, and onboarding's own messages are replies to the user, so quiet hours do not apply to them (WhatsApp TDD 4.8: "replies to the user's own messages are always allowed"). The 2-hour reminder is proactive and does respect quiet hours.

### 4.8 Test profiles and test numbers

- A number in `WHATSAPP_TEST_NUMBERS` that taps Get started (or verifies a web code for a new account) makes a test user: `createPhoneUser` sets `isTest` when the profile is created. Its applies run only against `/mock/greenhouse` and `/mock/naukri` (CLAUDE.md), unchanged.
- `reset` from a test number deletes its phone-made user (cascade, the resume blob through `storage`), so the onboarding test can run again from "hi". From any other number, `reset` is ordinary text.
- A test number linked to an account made before Y10 (`createdVia = google`) is not touched by `reset`; only phone-made users are deleted.
- The existing rule stays: a test profile may link only a test number (`claimLink`, `claimLinkByCode`).

### 4.9 Security and privacy

- **Codes.** 6 digits from `crypto.randomInt`. Only `HMAC-SHA256(PHONE_CODE_SECRET, phoneKey + ":" + purpose + ":" + code)` is stored. They last 10 minutes, die after 5 wrong tries, work once (`usedAt` set with `updateMany` where null), and a new one closes the open ones. The compare is constant-time. A code is never logged, never put in an event or a `WhatsAppMessage` row (the row says `template:swipeapply_code` and the status), and never shown again after it is sent.
- **Enumeration.** `start` answers the same for a number with and without an account. `not_on_whatsapp` does reveal that a number has no WhatsApp, which anyone can learn from WhatsApp itself; it is acceptable and tells the person why no code came.
- **Abuse of paid sends** (authentication messages cost money; a script could make us send thousands): per-number and per-address limits, the country allowlist, and a global alarm line in the report when codes sent in a day exceed 3× the day's sign-ins.
- **Sessions.** Minted exactly like Auth.js's own: a random token, the Session row, an `httpOnly` cookie with Auth.js's name. Sign-out deletes the row, as now. `phone-session.ts` is the only code outside Auth.js that writes `Session`.
- **The chat sign-in link** (`app` in the chat, the fallback when codes can't be sent, §4.10) is 32 random bytes in the URL; only its hash is stored. It lasts 15 minutes, works once, is sent only as a reply inside the window to the linked number, and signs in only that number's user.
- **Number and name.** The number is stored only in `WhatsAppLink.phone`. `PhoneCode` and the rate-limit keys use `phoneKey`. The WhatsApp profile name becomes `User.name` (the user can change it on the web); it is not logged. The email is shown masked in the chat (`r•••@gmail.com`), and pay and notice are never echoed ("Saved.").
- **The resume.** It lives in memory in the worker between the download and `storage.put`, never on disk and never in a log line. A document's `filename` and `caption` are not stored. A failure logs the kind (`not_pdf`, `too_big`, `read_failed`, `download_failed`) and the user id suffix only.
- **The media download** sends our token only to `graph.facebook.com` and to the `url` Meta returns, after checking that the URL is HTTPS and its host ends in `.fbsbx.com`, `.fbcdn.net` or `.whatsapp.net` (Y13 added `fbsbx.com`: the Cloud API's media URLs are on lookaside.fbsbx.com). Otherwise the download is refused (`download_failed`), so a forged payload can't make us send the token to someone else (the webhook signature already prevents forged payloads; this is a second guard).
- **Consent.** In the chat, the tap on Get started under W1's text (terms, privacy, messages from us, stop any time) is the opt-in, with `consentAt` stored. On the web, the line under "Send code" is the opt-in for the code and the messages that follow. STOP works from the first message on.

### 4.10 Failure handling

| Failure | Behaviour |
|---|---|
| Not a PDF (Word, image, voice) | W6a, and `asking` stays on `resume` |
| Over 5 MB (webhook `size` or download) | W6b |
| PDF unreadable (a scan, empty text) or the model fails | `resume_failed: read_failed` → W6c |
| Media download fails (expired, 4xx/5xx) | one retry with a fresh URL from the media id; then W6d ("send it again") |
| The resume has no name | `nameFallback` = the WhatsApp profile name; if that is empty too, the email step also asks the name ("And your full name, as on job forms?"), a rare extra typed step |
| The worker is down | inbound jobs wait in the queue (expire after 2 minutes, as now); the user sees nothing; `/api/health` shows the queue |
| `swipeapply_code` not approved yet, or the send fails | `PHONE_SIGNIN` stays off, and Google stays, until the template is approved. Once on, a failed send is 503 `code_unavailable`: the screen says to write *app* to us on WhatsApp, and `app` sends the one-time sign-in link (W11), which needs no template because the user wrote first. |
| A web code verified for a number that a different person later onboards in the chat | impossible: the number has one link; the chat finds the link and continues that user |
| Signups full | W12; nothing is created; the person can write again the next day |
| The feed has no set after onboarding (too few fitting jobs) | W8d ("No jobs fit yet. New ones come here as they're posted"), `mode: idle`; Y9's drops send the first fitting job when it arrives |
| Two messages at once (a document and a tap) | one at a time per sender (group concurrency 1); the second sees the first's saved answer |

### 4.11 Observability

- `FunnelEvent` steps: `whatsapp_onboard_welcome`, `whatsapp_onboard_start`, `whatsapp_onboard_resume` (detail: `read` or the failure kind), `whatsapp_onboard_step` (detail: the step key, once each), `whatsapp_onboard_done` (detail: seconds since start), `whatsapp_onboard_first_card`, `phone_code_sent`, `phone_code_verified` (detail: `signin_new`, `signin_known`, `link`, `change`), `chat_signin_link`, `google_signin` (the move's sign-ins, to see when Google can go), `phone_code_failed` (detail: `expired`, `wrong`, `dead`, `not_on_whatsapp`).
- `scripts/whatsapp-report.ts` adds one line: welcomes, starts, resumes read, done, first cards, the median and p90 seconds to done, the step where most stop, codes sent, codes verified, and the alarm when codes sent are over 3× verified.
- `GET /api/health` is unchanged (the inbound and outbound times already cover the chat).

### 4.12 Code map

```
src/modules/whatsapp/
  onboard.ts          Y14: nextStep(facts), ask(step), answer(step, message), startOrContinue, the internal events
  onboard-parse.ts    Y14: readCtc ("12 LPA", "12.5 lakh", "850000", "0"), readEmail, readCountry, readTrack, readNoticeDays (pure)
  identity.ts         Y10: createPhoneUser, placeholderEmail, isPlaceholderEmail, deletePhoneUser (test reset)
  phone-code.ts       Y11: issue(purpose, phone, userId?), verify(purpose, phone, code), issueChatLink, spendChatLink
  client.ts           Y11: sendTemplate gets the copy-code button component; Y13: downloadMedia(mediaId)
  webhook.ts          Y13: a document's mediaId, mime, size; contacts[].profile.name as name
  inbound.ts          Y14: unknown number → onboard.startOrContinue; a linked user in onboard mode → onboard
  chat.ts             Y14: mode "onboard" goes to onboard.ts before the agent and converse
  state.ts            Y14: the onboard state (Zod)
  copy.ts             Y14: W1–W12, Q1–Q8 (every string, one place); `stranger` removed
  cards.ts            Y14: the question messages (buttons, lists, the track list)
  worker.ts           Y14, Y15: binds onboard, the internal events, the reminder in the nudge
  nudge.ts            Y14: the 2-hour reminder (one per onboarding, window open, outside quiet hours)
  store.ts            Y10–Y14: the new reads and writes (the only Prisma toucher in the module)
src/modules/profile/parseResume.ts   Y10: emailLater, nameFallback, the placeholder never used
src/modules/jobs/warm.ts             Y15: warmUser(userId), extracted from warmFeeds (warmFeeds calls it)
src/modules/governance/              Y10: rule profile_email_missing; Y11: phoneCodeRules(); Y14: the onboarding rules
src/lib/phone-session.ts             Y11: createSession(userId) → Session row + Auth.js cookie (web only)
src/lib/queue.ts                     Y13: enqueueWhatsAppResume; Y15: enqueueWhatsAppWarm; enqueueWhatsAppInbound takes internal events
src/worker/handlers/whatsapp-resume.ts, whatsapp-warm.ts
src/app/api/auth/phone/start/route.ts, verify/route.ts          Y11
src/app/api/whatsapp/link/code/route.ts, link/verify/route.ts   Y12
src/app/api/auth/phone/chat/route.ts (the chat sign-in link)  Y11
src/app/api/whatsapp/number/route.ts (change number), src/app/(auth)/add-number/page.tsx   Y16
src/lib/auth.ts                      Y16: the Google provider removed after GOOGLE_SIGNIN_UNTIL
src/app/(auth)/sign-in/page.tsx and a phone-sign-in client component   Y12
src/components/account/whatsapp-card.tsx                        Y12, Y16
design/sign-in-phone.html                                       Y12 (light and dark, 390 px, ui-craft)
prisma/migrations/20261206000000_whatsapp_onboarding/           Y10
scripts/whatsapp-onboard-test.ts (offline), phone-code-test.ts (offline), whatsapp-onboard-smoke.ts (live, a test number)
config/rules.json                    the six rules of §4.7
```

Web code still imports only `@/modules/whatsapp` (its index), never `@/modules/apply` (memory: on Vercel any route reaching the apply index fails). `phone-code.ts` and `identity.ts` must not import the worker-only parts.

### 4.13 Env (ARCHITECTURE §11 additions)

```
WHATSAPP_ONBOARDING=0               # Y14: off = an unknown number gets the old stranger line; on = the welcome and onboarding
PHONE_SIGNIN=0                      # Y12: off = no number option on /sign-in, the code routes answer 503
PHONE_CODE_SECRET=                  # HMAC key for stored codes and chat sign-in links (32+ random bytes); web and worker
WHATSAPP_CODE_TEMPLATE=swipeapply_code   # the approved authentication template's name
WHATSAPP_CODE_TEMPLATE_LANG=en           # its language code
GOOGLE_SIGNIN_UNTIL=                # Y12, Y16: the last day of "Signed up with Google before?" (the move); empty = no Google
WHATSAPP_MEDIA_MAX_BYTES=5000000    # the resume cap, as the web upload's
```

`WHATSAPP_ENABLED`, `WHATSAPP_TEST_NUMBERS` and the rest of the WhatsApp env stay as they are. Both new switches need `WHATSAPP_ENABLED=1`.

### 4.14 Faster replies and fewer messages (Y17–Y20, owner 6 Dec)

The first live run (6 Dec, from a test number, 251 s from Get started to the first card) worked, but the owner found it slow and tiring: "it was not even showing typing", "the user is sending the message, waiting, sending a message, waiting", too many basic questions. Two goals: the dots within a second and the reply within 2.5 s of every message, and 5 messages from "hi" to the first card in place of 13.

#### 4.14.1 Where a reply's time goes (measured 6 Dec)

From the row the webhook writes to the first reply's row: 2–7 s per message (median 3 s; 6 s for the PDF, 7 s for the last step, which checks the day's set). The time before the webhook (Meta to Vercel, a cold start at times) is on top. The path:

1. Meta posts to `/api/whatsapp/webhook` on Vercel; it stores the row and puts a `whatsapp-inbound` job on the queue.
2. The worker polls the queue every 2 s (pg-boss's default), so a job waits 1 s on average and up to 2 s.
3. `handleLinkedMessage` awaits `markRead` with the typing dots (a round trip to Meta), so the dots appear only now, about a second before the reply, and a number nobody linked (the first "hi") never gets them.
4. The step reads the facts and saves (4–6 queries to Neon), then sends each reply in turn (a round trip to Meta each).

#### 4.14.2 Faster replies (Y17)

- **The dots from the webhook.** `processWebhook` calls `markRead(wamid, {typing: true})` for each message as soon as the signature passes, at the same time as the row is stored, before the queue. It is best effort and never changes the 200. It needs `WHATSAPP_ACCESS_TOKEN` on Vercel as well (until now worker side only); without it the webhook skips the call and the worker's own `markRead` stays as it is. Strangers get the dots too.
- **A faster queue.** `whatsapp-inbound` is polled every 0.5 s (`pollingIntervalSeconds` on its `boss.work`), the other queues stay at 2 s. LISTEN/NOTIFY (pg-boss 12's `notify`) is the next step if 0.5 s is not enough.
- **The worker's `markRead` no longer waits.** `handleLinkedMessage` starts it and goes on; the dots are refreshed while the step runs.
- **A timing line per message.** The job carries `receivedAt` (the webhook's clock); the worker logs `whatsapp timing (<kind>): meta→webhook Ns, queue Ns, handled Ns` (no number, no text). The live run reads the same from the rows.

Target: dots under 1.5 s and the first reply under 2.5 s after the webhook, median.

#### 4.14.3 The "what we found" message (Y18)

Once the resume is read, one message in place of the email and tracks steps: the first name, the current role and years, three top skills, the masked email, the suggested roles, and the count of open jobs in India for the suggested roles posted in the last 30 days, when it is known in 2 s (else the line goes without it; it is a count of the roles, not of judged fits), with the buttons Looks right, Change roles and Other email. Looks right saves the email (confirmed) and the suggested tracks in one tap and starts the warm. It shows the user something back before asking more, which the run lacked: the resume was read in silence.

#### 4.14.4 One form for the rest (Y19, Y20)

WhatsApp's buttons offer 3 choices and its lists one pick, so several answers in one message need a WhatsApp Flow: a form that opens inside the chat (dropdowns, radio buttons, checkboxes, number fields, values filled in) and comes back as one `nfm_reply` message (`kind: "flow"` is already parsed). Without an endpoint of ours, the values to fill in go in the message (`flow_action: "navigate"` with the screen's data).

- **Preferences (Y19)**, sent right after the PDF so it is filled while the resume is read: notice period (dropdown), current CTC and expected CTC (number fields, the expected one suggested at current + 30%), where to work (India, India and US, anywhere), citizenship (filled with the home country from the number's code), and the routine consents as an explicit Yes or No (never ticked for the user). The answers are saved with the same keys and `source = user`, so `nextStep` skips those steps as it does today.
- **Roles (Y20)**: Change roles opens a second small Flow, a checkbox group of the tracks with the suggested ones ticked.
- **The fallback is today's steps.** A Flow that fails to send, a client too old to open it, or a user who types instead: the button steps run as now, unchanged.

| # | The user | We send |
|---|---|---|
| 1 | hi | the welcome and Get started (dots at once) |
| 2 | Get started | "Send your resume (PDF)" |
| 3 | the PDF | "Reading it", then the preferences form ("Step 2 of 3") |
| 4 | submits the form | the "what we found" message with the job count |
| 5 | Looks right | the first card at once, "11 more today" |

Open with the owner: whether a Yes or No field in a form satisfies "asked once" for the acknowledgements (§11, D3; the rule in CLAUDE.md); whether sending the PDF can be the agreement (Get started's tap goes, 4 messages); whether Meta asks for business verification before Flows: it does (6 Dec: a draft Flow sent to an open window was refused with `139000 Blocked by Integrity`; the WABA's business verification is `pending_submission`), so the form waits on the owner verifying the business. The LinkedIn tip stays the answer for people without a resume: LinkedIn's own More → Save to PDF, read by the same reader.


#### 4.14.5 Fewer messages without Flows (owner, 6 Dec)

Flows wait on business verification (4.14.4), so the owner chose to cut the messages with buttons alone in the meantime; it stays as the fallback once Flows send.

- **Both CTCs in one message.** The current-CTC step asks both ("Type both, like *12, 15*"); `parseCtcPair` reads two numbers split by ", ", "and", "to", "/" or " - " (a comma splits only with a space after it, so "12,00,000" is one number). Two save both and skip the expected step; one is the current CTC and the expected step follows with its +20% and +30% buttons, as before. *I'm a fresher* is unchanged.
- **"What we found" carries location and citizenship.** It adds "Jobs in: India" (for a home in India) and "Citizen of: <home country>", each only while unanswered, and Looks right saves them with the email and the tracks (`source = user`: the user saw and confirmed them). The buttons become Looks right and Change something; Change something opens a list (Roles, Email, Where to work, Citizenship) that saves the rest as shown and asks that one as its own step.

From the PDF on, the answers are: notice (one tap), both CTCs (one message), Looks right, the consents: 4, where the first live run had 9. Messages from "hi" to the first card: 7 (hi, Get started, the PDF and those 4), from 13.
---

## 5. Copy of every message

WhatsApp formatting (`*bold*`), no emoji (CLAUDE.md UI rules apply to the chat), plain words, "I" for the agent (Y6). `<base>` is the app's URL. The button titles fit 20 characters and the list rows 24.

**W1 — welcome** (the first message from an unknown number)
> Hi, I'm SwipeApply. I find jobs that fit you and apply to them for you, on each company's own form. You tap Apply; I do the rest.
>
> Setting up takes about 3 minutes: your resume and a few taps.
>
> By tapping *Get started* you agree to our Terms and Privacy Policy (<base>/privacy) and to messages from me here about jobs and your applications. Write *stop* any time.

Buttons: `Get started` · `How it works`

**W2 — how it works**
> 1. You send your resume. I read it and look for jobs that fit, on company career pages.
> 2. Each job comes here as a card. *Apply* sends a real application. *Skip* tells me what you don't want.
> 3. If a form asks something only you know, I ask you here.
>
> You can also use SwipeApply on the web, with this number.

Buttons: `Get started`

**W3 — the resume**
> Send me your resume as a PDF: tap the clip, then *Document*.
>
> No PDF at hand? On a computer, open your LinkedIn profile, click *More*, then *Save to PDF*, and send that file.

**W4 — received** (sent with Q1 straight after)
> Got it. I'm reading it now.

**W5 — still reading**
> Still reading your resume. One moment.

**W6a — not a PDF**
> Please send it as a PDF. Job forms take a PDF; Word files and photos don't go through.

**W6b — too big**
> That file is over 5 MB. Please send a smaller PDF.

**W6c — unreadable**
> I couldn't read that PDF. If it's a scan or a photo, export your resume as a PDF from Word or Google Docs (or use LinkedIn's *Save to PDF*) and send it again.

**W6d — download failed**
> That file didn't come through. Please send it again.

**Q1 — notice** (list, button `Choose`)
> While I read it: how soon could you join a new job?

Rows: `Immediately` · `15 days` · `30 days` · `60 days` · `90 days` · `More than 90 days` (the reply then asks "How many days?")

**Q2 — current CTC**
> What's your current yearly CTC? Type it like *12 LPA* or *850000*. It only goes on job forms that ask for it.

Buttons: `I'm a fresher`. Saved reply: "Saved." A miss: "I need a number, like *12 LPA* or *850000*. If you're not earning now, tap *I'm a fresher*."

**Q3 — expected CTC** (the buttons only when Q2 read as lakhs above 0; the numbers rounded to one decimal)
> And what CTC do you expect?

Buttons: `+20% · 14.4 LPA` · `+30% · 15.6 LPA` · `Type it`. Otherwise: "And what CTC do you expect? Type it like *12 LPA*."

**Q4a — email, from the resume**
> Employers will reach you at *r•••@gmail.com*, the email on your resume. Is that right?

Buttons: `Yes` · `Use another`

**Q4b — email, none on the resume, or "Use another"**
> What email should employers use? Type it.

A miss: "That doesn't look like an email. Type it like *name@gmail.com*."

**Q5 — tracks**
> From your resume, I'll look for *Backend* and *Full-stack* roles. Is that right?

Buttons: `Looks right` · `Change`. Change opens a list (button `Pick one`): the suggested tracks first, then the others, at most 9, with `Other (type it)` as the 10th row. After each pick: "Added *Data engineering*. Anything else?" with `That's all` · `Add another` · `Start over`.

**Q6 — location**
> Where do you want to work?

Buttons: `India` · `India + US` · `Anywhere`

**Q7 — citizenship** (the home country from the resume; India when none)
> Which country are you a citizen of?

Buttons: `India` · `Another country` (then "Which one? If more than one, separate them with commas.")

**Q8 — acknowledgements**
> Forms often require accepting a privacy notice, a "my answers are true" declaration or an arbitration agreement before they take an application. May I accept these for you on every form? I never tick marketing opt-ins or anything about you, like work authorization.

Buttons: `Yes, accept them` · `No, ask each time`

**W8a — done**
> You're all set, *Asha*. Here's your first job:

(then the card from `cards.ts`, Apply · Skip · More)

**W8b — done, when the feed comes later**
> Your first jobs are ready. Here's one:

**W8c — finding**
> You're all set, *Asha*. I'm finding jobs that fit you now; they'll be here in a minute or two.

**W8d — nothing yet**
> You're all set, *Asha*. No open job fits you well right now. New ones come here as soon as they're posted.

After the first card, once: "New jobs come here as they're posted. Write *jobs* any time, or *app* to open SwipeApply on the web."

**W9 — the reminder** (once, 2 hours after the last message with a step open, the window still open)
> Still there? You're a few taps from your first jobs.

(then the pending question again)

**W10 — help during onboarding**
> I'm setting up your profile so I can apply for you. Answer the question above, or write *stop* to end.

**W11 — app / login**
> Here's your sign-in link: <link> (it works once, for 15 minutes). Next time you can also open <base>/sign-in and type this number; the code comes here.

**W12 — signups full**
> A lot of people are signing up right now. Please write *hi* again tomorrow and I'll set you up.

**Test reset** (test numbers only)
> Test account deleted. Write *hi* to start again.

**Web: `/sign-in`, the number screen**
- Heading: "Sign in with your WhatsApp number"
- Field: the country code (+91) and the number
- Button: "Send code"
- Under it: "We'll send a code on WhatsApp. By continuing you agree to the Terms and Privacy Policy and to messages from SwipeApply on WhatsApp."
- Below, for the 30 days of the move only: "Signed up with Google before? Sign in once to add your number"

**Web: the code screen**
- "Enter the 6-digit code we sent on WhatsApp to +91 ••••• ••482."
- "Send again" (after 30 s) · "Change number"
- Errors: "That code isn't right. 4 tries left." · "That code has expired. Send a new one." · "We couldn't reach this number on WhatsApp. Check it; SwipeApply works through WhatsApp." · "Too many codes for this number. Try again in an hour." · "We can't send codes right now. Write *app* to us on WhatsApp for a sign-in link."

**Template `swipeapply_code`** (category authentication, English): Meta's fixed body "*{{1}}* is your verification code. For your security, do not share this code.", footer "This code expires in 10 minutes.", button "Copy code".

**Account → WhatsApp card**: the number masked, "Change number", "Stop messages", "Delete account". During the move, for a user with no number: "Add your WhatsApp number" (the number and code screens) and "Or send a message from WhatsApp" (the Join link).

**`/add-number`** (after a Google sign-in, no number yet): "Add your WhatsApp number. From <date> it's how you sign in." · the number field · "Send code" · "Later" (until the last day).

---

## 6. API

| Method and path | Auth | Body | Answers |
|---|---|---|---|
| `POST /api/auth/phone/start` | none | `{ phone }` | 200 `{ sent, resendIn }` · 400 `invalid_number` / `country` · 422 `not_on_whatsapp` · 429 `rate_limited` + `Retry-After` · 503 `code_unavailable` |
| `POST /api/auth/phone/verify` | none | `{ phone, code }` | 200 `{ next }` and the session cookie · 400 `wrong` (+ `triesLeft`) / `expired` / `dead` · 429 |
| `POST /api/whatsapp/link/code` | session | `{ phone }` | as `start`, purpose `link` · 409 `number_in_use` |
| `POST /api/whatsapp/link/verify` | session | `{ phone, code }` | 200 `{ linked: true, masked }` · 400 as `verify` · 409 `number_in_use` / `test_number` |
| `GET /api/auth/phone/chat?token=` | none | — | the chat sign-in link: the session cookie and a redirect to `/feed` · 400 `expired` / `used` |
| `POST /api/whatsapp/number` | session | `{ phone }`, then `{ phone, code }` | change number: as `start`, then 200 `{ changed: true, masked }` · 409 `number_in_use` |
| `DELETE /api/whatsapp/link` (exists) | session | — | 409 `number_is_account` for a user who signs in with the number (every user once Google is gone); "Stop messages" uses the settings route |

All are Zod-validated; a malformed body is 400, never 500. The routes live under `/api`, outside the proxy's matcher, as the webhook does. They run on Node (`runtime = "nodejs"`) for `crypto`. Sending a code is the one Graph call a web route makes. It goes through `@/modules/whatsapp`'s exported `sendCode`, so `client.ts` is still the only reader of the token.

---

## 7. Testing

- **`scripts/phone-code-test.ts`** (offline, a memory store and a stub client): a code is stored only as a hash; it works once; wrong 5 times kills it; it expires at 10 minutes; a new code closes the old; the limits per number and per address; a country outside the list is refused; `start` answers the same for known and unknown numbers; verify makes a phone user for a new number and finds the user for a linked one; the session row and the cookie name over HTTP and HTTPS; the chat sign-in link works once and only for its number's user; change number refuses a number that has an account. PASS/FAIL line.
- **`scripts/whatsapp-onboard-test.ts`** (offline, stubs for the client, the parse and the feed): the whole S1 from "hi" to the first card, checking each message's buttons against §5. A "hi" alone creates nothing. Every step skips when the answer exists (a web user's), and resumes after a gap. A miss restates, and a second miss gives help. Stop works mid-onboarding and the next message continues. A document while waiting on Q2 is read. `resume_failed` asks for the file again and keeps the answers. Another account with the same email changes nothing. A test number gets `isTest` and `reset` works only for it. The model stub is never called in onboard mode. No email, CTC or number appears in any text the stubs log. The CTC parser table (about 20 inputs). PASS/FAIL line.
- **`scripts/resume-test.ts`** (exists) gets: `emailLater` saves with an empty email; a placeholder account email is never copied into the profile; `nameFallback` fills an empty name.
- **`scripts/whatsapp-onboard-smoke.ts`** (live, Y15): drives the real webhook path with a signed payload from a test number and a fixture PDF uploaded to Meta's media endpoint, checks the profile, the answers and the first card row, prints the seconds to done, then resets.
- **By hand with a phone** (Y15, Y17's successor): the owner's second SIM, a test number, from "hi" to an Apply on `/mock/greenhouse`, timed.
- **Web** (Y12): the sign-in screens at 390 px, light and dark, every state (number, sending, code, wrong, expired, not on WhatsApp, rate limited, unavailable), checked in the browser pane; `npx playwright test` gets one spec for the code screen with a stubbed `start` and `verify`.

---

## 8. Rollout

1. Y10 and Y11 land with both switches off. The `swipeapply_code` template is submitted in Y11 (authentication templates are usually reviewed within minutes to hours).
2. Y12 turns on `PHONE_SIGNIN` on the preview host first, then production, once the template is approved, and sets `GOOGLE_SIGNIN_UNTIL` 30 days out: Google becomes "Signed up with Google before?" and every Google sign-in without a number goes to `/add-number`. Y16 removes the Google provider on that day, once the report shows the active users have numbers.
3. Y13 and Y14 land with `WHATSAPP_ONBOARDING=0`, which keeps the old stranger line. Y15 tests on test numbers, then turns it on in production, and the landing page and the Account card get the `wa.me` "Hi" link.
4. The first 50 chat-first users are watched in the report (median time to done, the step where people stop, codes vs sign-ins). The 250-unique-users-a-day tier caps business-initiated messages, not replies, so onboarding is not limited by it; the drops that follow are, which is why `whatsapp_signups_per_day` starts at 200.
5. Business verification (Meta) lifts the tier; `whatsapp_signups_per_day` is raised with it.

---

## 9. Risks

| Risk | Mitigation |
|---|---|
| Code-sending abuse (paid authentication messages, "OTP pumping") | per-number, per-address and country limits; the alarm line in the report; `PHONE_SIGNIN` off at once if it fires |
| A person loses their number (a new SIM) and so their account | Change number while signed in (S6); a lost phone is helped by hand (`scripts/change-number.ts`, later). There is no second sign-in method, by design (D5) |
| A recycled number: the next owner of a SIM gets the old user's account | Indian operators recycle numbers after about 90 days of disconnection. A sign-in by number for an account with no inbound message for 180 days asks for the account's email to be typed before it opens (Y11, cheap, the email is masked in the prompt). Noted as a decision to confirm (§11 D9). |
| The first feed takes minutes for a new user | Y15 measures; the fallback of §4.6 (degraded cards first) |
| People send photos or Word files | W6a every time; the funnel's resume detail shows how often; if it's common, a follow-up converts DOCX to PDF in the worker |
| Meta changes the authentication template rules or prices, or the template is paused | the code route reads the template name from env; the chat sign-in link (`app`) needs no template and keeps the web reachable |
| The placeholder email leaks into a form | the runner's `profile_email_missing` rule blocks before a browser opens; `resume-test` checks the merge never copies it |
| The 250-a-day business-initiated limit caps codes to new numbers | chat-first sign-ups don't count (the user writes first); business verification lifts it |
| Y4's known gap (a send and an inbound writing state together) | onboarding's background results come as internal inbound messages in the user's group, so they never write state beside the user's own message |

---

## 10. Tasks

[TASKS.md](TASKS.md): Y10 (identity and the migration), Y11 (phone codes and sessions), Y12 (the sign-in and link screens), Y13 (a resume from a WhatsApp document), Y14 (the onboarding conversation), Y15 (the first cards and the timed run, switch-on), Y16 (the move off Google, and Change number), and after the first live run (6 Dec, §4.14) Y17 (faster replies), Y18 (the "what we found" message), Y19 (the preferences form), Y20 (the roles form). Y13 takes over the old Y8 ("a resume sent as a document"), which waited on Y7's first month; the owner's 5 Dec ask makes it needed now.

---

## 11. Decisions closed with the owner (5 Dec 2026)

The owner wrote on 5 Dec, after the research on Backdoor AI:

- **D1. The phone number is the account.** A person who comes from WhatsApp is checked by their number: a known number continues its account, an unknown one is onboarded. A message from the number is proof enough, so no code is sent to a chat-first user ("what's the point of asking for the OTP when the user is onboarding itself from WhatsApp? It's already verified").
- **D2. Web sign-in is the mobile number and a code sent on WhatsApp, WhatsApp only** (no SMS). Verifying it signs the person in and links (verifies) their WhatsApp at once. (Version 1 kept Google beside it; D5 retired it.)
- **D3. Onboarding happens in the chat as fixed steps with buttons, typing kept to a minimum**, and it ends with jobs sent in the chat ("we don't want the user to type so many things").
- **D4. Templates at each step**, as the owner put it, are the fixed step messages of §5. Inside the 24-hour window they are free-form interactive messages, which need no Meta review. The one Meta template this adds is `swipeapply_code` for web sign-in codes.

- **D5. One way to sign in: the number and a WhatsApp code** (owner, 5 Dec, when the merge question came up: a single sign-in method, OTP only, and the email the user gives is just used to send applications). Google sign-in is retired after a 30-day move for the 19 existing users (S4). The email is form data, so two accounts with one email are not a conflict and nothing is merged (S5). This replaced version 1's default, a merge through a Google sign-in link.
- **D6. Web access for a chat-first user**: the number and a WhatsApp code on `/sign-in`, or *app* in the chat for a one-time link, the fallback when codes can't be sent (follows from D5).

Asked on 5 Dec and closed the same day: the owner kept these defaults ("keep the defaults for D7 D8 D9").

- **D7. No resume at hand**: the resume is required (forms upload it), with the LinkedIn "Save to PDF" tip and one reminder. Alternative: a profile from chat answers first, the PDF asked at the first Apply.
- **D8. The questions**: the core 8 of §4.4. Relocation and sponsorship are guessed per job from citizenship, and employment type and AI essays are not asked. Alternatives: the full web set (10); a minimum of 5 with citizenship and acknowledgements asked when a form needs them.
- **D9. Recycled numbers**: an account idle for 180 days asks for its email before a sign-in by number opens it (§9).

---

## 12. Sources

- Meta, WhatsApp Cloud API: Webhooks, messages (`text`, `interactive`, `document`; `contacts[].profile.name`): developers.facebook.com/docs/whatsapp/cloud-api/webhooks/components
- Meta, Media: retrieve the URL, download (URL valid 5 minutes, bearer token), size limits per type: developers.facebook.com/docs/whatsapp/cloud-api/reference/media
- Meta, Authentication templates (fixed body, security disclaimer, expiry footer, copy-code and one-tap buttons): developers.facebook.com/docs/whatsapp/business-management-api/authentication-templates
- Meta, Interactive messages (3 buttons, 20 characters; lists of 10 rows, 24 characters): developers.facebook.com/docs/whatsapp/cloud-api/messages/interactive-reply-buttons-messages, .../interactive-list-messages
- Meta, Error codes (131026 message undeliverable, 131047 re-engagement): developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes
- Meta, Pricing and messaging limits: developers.facebook.com/docs/whatsapp/pricing, .../messaging-limits (WhatsApp TDD §12 has the figures used here)
- Auth.js v5: database sessions, the session cookie name (`node_modules/@auth/core/lib/utils/cookie.js`), account linking while signed in: authjs.dev/concepts/session-strategies, authjs.dev/reference/core/adapters
- Backdoor AI (backdoorai.app), onboarding read on 5 Dec by the session that started this one: chat-only, a resume, a LinkedIn link or a voice note, then role, company type and location in words, a demo in about 2–3 minutes
- The code read on 5 Dec: `src/modules/whatsapp/{inbound,link,webhook,client,chat,copy}.ts`, `src/modules/profile/parseResume.ts`, `src/app/api/profile/resume/route.ts`, `src/app/onboarding/{confirm,questions}`, `src/lib/auth.ts`, `src/modules/jobs/{warm,functions}.ts`, `prisma/schema.prisma`
