# Wingman Pro: a paid plan, paid through Dodo Payments — technical design (Phase B)

Version 1, 9 Dec 2026. The owner, 9 Dec: job supply grew (32,845 Naukri jobs from jobsinblr on 9 Dec, 75,723 open India
jobs), so the agent finds far more strong matches than the 12 daily picks a user can send. Free keeps a daily allowance;
past it the user pays **₹399 a month** for unlimited applies, through **Dodo Payments**. The owner's 5-screen canvas
(claude.ai artifact `PQQG4HRQ1LXtUMd9f4tjoW`) is the starting UI; the paywall's final design waits for the owner's OK
(section 5). ARCHITECTURE stays the source of truth: B3 adds §6.28 and the env names to §11.

---

## 1. Goals and non-goals

**Goals**
- Free: `free_applies_per_day` applications a day (default 12, the owner's "10-20"; one number in `config/rules.json`).
- Pro, ₹399 a month: no plan cap. Every other governance rule still applies (company per week, in flight, daily safety
  cap `max_applications_per_day`, duplicate role, min score).
- A right swipe past the allowance is refused before anything is recorded, so the job stays in the feed and can be sent
  the moment the user upgrades.
- Pay in Dodo's hosted checkout (UPI autopay, cards; INR, India billing address), from localhost in test mode and from
  production in live mode, with the same code.
- Robust payments: signed webhooks, idempotent, order-independent, a return page that does not wait for the webhook,
  a reconcile that heals a missed webhook, and one source of truth for "is this user Pro".
- Cancel at the end of the paid month, resume, update the card or UPI mandate, and see invoices, from Wingman.

**Non-goals (this phase)**
- No standing "apply for me without a swipe" consent. Pro sends what the user right-swipes, plus one explicit tap a day,
  "Apply to all N strong matches" (section 4.6); each job in it is the user's right swipe through `swipeRight`. A
  no-tap mode needs its own owner decision (section 11).
- No yearly plan, coupons, trials, team plans or plan changes (one product, one price).
- No refunds from our UI: refunds are made in Dodo's dashboard; their webhooks are handled (4.4).
- No WhatsApp purchase flow (the paywall links to the web).

## 2. Facts the design rests on (code, Dodo docs and the test account, 9 Dec)

- `swipeRight` (`modules/apply/lifecycle.ts`) is the one place every apply starts (feed, job page, company "Apply to
  all", share links, WhatsApp). It takes a per-user advisory lock and reads `historyFor` (today's applications, in
  flight, company week, duplicate role) under it. A full queue (`max_in_flight`) is refused there without recording
  the swipe: the pattern the plan cap follows.
- "Today" is the UTC day (`startOfTodayUtc`), and a blocked application does not count (`dailyUsage`).
- The daily set (`modules/jobs/daily.ts`) holds `DAILY_SET_SIZE` (12) picks a day.
- Dodo (docs.dodopayments.com, read 9 Dec): Standard Webhooks signatures (`webhook-id`, `webhook-timestamp`,
  `webhook-signature: v1,<base64>`; HMAC-SHA256 over `id.timestamp.body` with the base64 key after `whsec_`; 5-minute
  window), retries up to 8 times over ~28 hours, may deliver twice and out of order, 30 s timeout. Subscription
  statuses: `pending active on_hold paused cancelled failed expired past_due`. `subscription.failed` is terminal (no
  access); `on_hold` is a failed renewal, recoverable by updating the payment method; `past_due` is a grace period
  with access. `subscription.renewed` is the signal that a month was paid.
- Dodo: the subscription period must be longer than the payment frequency or it expires after one charge. The product
  is ₹399 every 1 month for 10 years, `tax_inclusive` (GST in the price), created in test mode 9 Dec as
  `pdt_0Nthc1PAXoSisRT0lBmas`. Currency locks at the first charge, so checkout always sends `billing_currency: INR` and
  `billing_address.country: IN`.
- Dodo: Indian cards run on an RBI e-mandate; renewals may take up to ~48 h to settle. Test cards: success
  4576 2389 1277 1450 (India Visa), decline 4706 1312 1121 2123, renewal failure 4000 0000 0000 0341; UPI
  `success@upi` / `failure@upi`. `PATCH /subscriptions/{id} {next_billing_date}` brings a renewal forward in test mode.
- Dodo cannot reach localhost: a webhook endpoint is created through the API (`POST /webhooks`, its key from
  `GET /webhooks/{id}/secret`) on a `cloudflared` quick tunnel for local tests.
- Test mode sends real `[TEST MODE]` emails to the customer address: test users use addresses we own or `example.com`.
- Seen in the test account (9 Dec, B4): checkout `metadata` is copied onto the subscription and its payments; Dodo
  keeps the subscription in USD (431) while the charge is ₹399 INR (`GET /payments`), so the UI shows the product's
  price, never `Subscription.amount`; the checkout refuses a cardholder name with digits; Indian cards and UPI go
  through Dodo's processor's simulator page (Cashfree) for the bank step. Wingman has no account or code there.

## 3. Options and decision

| Question | Options | Decision |
|---|---|---|
| Provider | Razorpay, Stripe, Cashfree, Dodo | **Dodo** (owner, 9 Dec): merchant of record, UPI and cards in INR. |
| SDK | `dodopayments` npm, plain `fetch` | **`fetch`** in `modules/billing/dodo.ts`: five calls, no new dependency (CLAUDE.md), signature check in `node:crypto`. |
| Truth on a webhook | apply the payload; fetch the subscription | **Fetch** `GET /subscriptions/{id}` on every subscription and payment event, and store that. Out-of-order and duplicate events then cannot move a user backwards; a failed fetch answers 500 so Dodo retries. |
| Where the cap is enforced | a `check('swipe_right')` rule; before the swipe is recorded | **Before**, under the swipe lock (like a full queue), so the job is not lost; the passing `check('swipe_right')` records the plan in its event. |
| Who is Pro | a flag on User; derived from subscriptions | **Derived** (`entitlement()` over `Subscription` rows): no flag to drift. |
| What counts | swipes; applications | **Applications started today, not blocked** (the number `max_applications_per_day` already uses). |

## 4. Architecture

### 4.1 Components

- `src/modules/billing/` (exported through `index.ts`; web and worker may import it; it never imports `apply`):
  - `dodo.ts` — the API client: `createCheckout`, `getCheckout`, `getSubscription`, `patchSubscription`,
    `portalSession`; base URL from `DODO_PAYMENTS_ENVIRONMENT`; 10 s timeout; one retry on 5xx and network errors;
    errors carry the status, never the key.
  - `signature.ts` — `verifyWebhook(rawBody, headers, secret, now)`: Standard Webhooks, constant-time, several `v1`
    signatures, a 5-minute window both ways, comma-separated secrets for rotation.
  - `entitlement.ts` — `planOf(userId)` → `{ plan: "free" | "pro", subscription?, until? }`; `entitled(sub, now)` (pure).
  - `checkout.ts` — `startCheckout(user)`, `finishCheckout(user, attemptId)`.
  - `webhook.ts` — `receiveBillingWebhook(raw, headers)`: verify, store, process.
  - `sync.ts` — `syncSubscription(subscriptionId)` (fetch + upsert, used by all paths), `reconcileStale()`.
  - `manage.ts` — `cancelAtPeriodEnd`, `resume`, `portalLink`.
- Routes (section 6), the plan cap in `swipeRight` (4.5), `scripts/billing-*.ts` (section 7).

### 4.2 Data model (migration `billing`, additive)

```prisma
model Subscription {               // one row per Dodo subscription, kept in step by syncSubscription
  id              String   @id     // Dodo subscription_id (sub_…)
  userId          String
  customerId      String           // Dodo customer_id
  productId       String
  status          String           // pending | active | on_hold | paused | cancelled | failed | expired | past_due
  paidThrough     DateTime?        // next_billing_date while it renews; the end of the paid month once cancelled
  cancelAtPeriodEnd Boolean @default(false)
  amount          Int              // recurring_pre_tax_amount, smallest unit (paise)
  currency        String
  syncedAt        DateTime         // when we last read it from Dodo
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt
  user User @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@index([userId])
}

model CheckoutAttempt {            // every checkout session we open
  id           String   @id @default(cuid())   // sent as metadata.attemptId
  userId       String
  sessionId    String   @unique                // Dodo cks_…
  url          String                          // reused for a second tap within 30 minutes
  status       String   @default("open")       // open | paid | failed | abandoned
  subscriptionId String?
  error        String?                         // Dodo's error_code, never card data
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt
  user User @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@index([userId, createdAt])
}

model BillingEvent {               // the webhook inbox: one row per webhook-id
  id          String   @id         // webhook-id
  type        String               // subscription.active, payment.failed, …
  objectId    String?              // subscription_id or payment_id
  userId      String?
  occurredAt  DateTime             // the payload's timestamp
  receivedAt  DateTime @default(now())
  processedAt DateTime?
  attempts    Int      @default(1)
  error       String?
  data        Json                 // the payload's data without customer, billing and card fields
  @@index([objectId])
}
```

`User` gets `billingCustomerId String?` (Dodo `customer_id`, set at the first sync), so a second checkout attaches the
same customer and the portal opens without a lookup. Account deletion (`deleteAccount`) cancels any renewing
subscription first (`PATCH status=cancelled`), then the rows go by cascade; `BillingEvent` keeps no personal data.

### 4.3 Checkout, return and entitlement

1. `POST /api/billing/checkout` (signed in, profile required). Under a per-user advisory lock: Pro already → 409
   `already_pro`; an `open` attempt under 30 minutes old → its URL again (a double tap opens one session); else
   `POST /checkouts` with `product_cart [{DODO_PRO_PRODUCT_ID, 1}]`, `customer` (`{customer_id}` when known, else the
   user's real email and name; a phone-made user's placeholder email is never sent: they type it in checkout),
   `billing_address {country: "IN"}`, `billing_currency: "INR"`, `return_url = APP_URL/api/billing/return?attempt=<id>`,
   `metadata {userId, attemptId}`. Rate limit 10 an hour. Answer `{url}`; the client goes there.
2. Dodo redirects to `return_url` (paid, failed or closed). `GET /api/billing/return` never trusts its query string:
   it loads the attempt (must belong to the signed-in user), `GET /checkouts/{session}` and, with a subscription id,
   `syncSubscription`. Then it redirects to `/pro?state=active|pending|failed`. A UPI mandate still processing shows
   "pending" and the page polls `GET /api/billing` (every 3 s, 2 minutes) until the webhook or a sync lands.
3. `entitled(sub, now)`: `active` or `past_due` → Pro; `cancelled` with `paidThrough > now` → Pro to that date;
   `active` with `paidThrough` more than 3 days past → treated as stale (renewal unknown): Pro for those 3 days while
   `reconcileStale` asks Dodo; everything else (`pending on_hold paused failed expired`) → Free. `planOf` takes the
   best of the user's rows.

### 4.4 Webhooks

`POST /api/billing/webhook` reads the raw body (`request.text()`), then `receiveBillingWebhook`:

1. Verify (4.1). Bad or missing signature, or a timestamp outside 5 minutes → **401**, nothing stored.
2. `INSERT … ON CONFLICT (id) DO NOTHING` into `BillingEvent`. Already there and processed → **200** (duplicate).
   There but not processed (an earlier attempt failed) → process again, `attempts + 1`.
3. Process by type:
   - `subscription.*` → `syncSubscription(data.subscription_id)`.
   - `payment.succeeded | payment.failed | payment.processing | refund.* | dispute.*` with a `subscription_id` →
     the same sync; `payment.failed` on a checkout also marks the open `CheckoutAttempt` `failed` with `error_code`.
   - anything else → stored and marked processed.
   The user is found from `metadata.userId` (checkout metadata travels to the subscription), else from the
   `customer_id` on `User.billingCustomerId`. Neither → stored with `error = "unknown_user"`, answered 200 (a retry
   cannot fix it), and reported by `billing-report`.
4. Success → `processedAt`, **200**. Dodo API down or the database failing → **500**, so Dodo retries (8 times over
   ~28 h). The handler finishes well inside the 30 s timeout (one API call, two writes).

`syncSubscription` writes only if the fetched state differs, under an advisory lock on the subscription id, so two
events for one subscription at once write one after the other. Each change writes a `BillingEvent`-linked log line
`billing: <sub> <old> → <new>` (no names, emails or amounts).

### 4.5 The plan cap in `swipeRight`

Inside the swipe transaction, after the in-flight check: `if (plan === "free" && counts.applicationsToday >=
free_applies_per_day) throw PlanLimit` → `{ ok: false, reason: "blocked", rule: "free_plan_daily_limit" }`, nothing
recorded, so the job stays in the feed. `planOf` is read before the transaction (one query; a payment landing during
a swipe is seen on the next one). `applyToAll` adds the plan room to its caps, so "Apply to all" on a company page
sends what the allowance leaves and says why the rest wait. The passing `check('swipe_right')` gets `plan` in its
context and writes it in the event message ("swipe_right passed (pro)"). With `PRO_PLAN` unset there is no cap
(today's behaviour): the switch for rollout. Test profiles are capped like everyone.

### 4.6 Pro: apply to every strong match (after the UI is approved)

`applyToStrongMatches(userId)` (`apply/lifecycle.ts`): today's strong matches (the feed's ranked list over the strong
threshold, the daily set first), each through `swipeRight`, best first, held by the same caps as `applyToAll`. Called
only from the user's tap on "Apply to all N"; Free users get the upgrade sheet instead.

### 4.7 Security, failures, observability

- Keys only in env (§11); the webhook key never leaves `signature.ts`; Dodo errors are logged as `status + code`.
- No card data ever touches Wingman (hosted checkout). No email, phone or name in logs or `BillingEvent.data`.
- The checkout route and the return route need a session; the webhook route needs only a valid signature.
- Failure table: webhook lost → return-page sync, then `reconcileStale` (worker, hourly: subscriptions whose
  `paidThrough` passed or `syncedAt` older than 24 h while active; open attempts older than 2 h → fetched, then
  `abandoned`). Dodo down during checkout → 502 "Payments are not reachable, nothing was charged". Double tap →
  one session. Pay twice in two tabs → two subscriptions; `billing-report` lists users with two renewing ones to
  cancel and refund (Dodo dashboard). Renewal fails → `on_hold` → Free, the Pro page says "Update payment" (portal).
- `scripts/billing-report.ts`: counts by status, unprocessed and unknown-user events, open attempts, doubles.

### 4.8 Env (§11)

`DODO_PAYMENTS_API_KEY`, `DODO_PAYMENTS_WEBHOOK_KEY` (`whsec_…`; two comma-separated during a rotation),
`DODO_PAYMENTS_ENVIRONMENT` (`test_mode` | `live_mode`), `DODO_PRO_PRODUCT_ID`, `PRO_PLAN` (1 = the free cap and the
paywall are on), `APP_URL` (the return URL's origin; falls back to the request's).

## 5. UI: the paywall loop (owner, 9 Dec: "research how apps reveal the premium thing, then build it")

**5.1 What the research found** (sources in 12)

- **When apps ask.** Freemium apps ask at the moment the free limit stops something the user is doing:
  - Tinder's out-of-likes screen on a right swipe, with a refill countdown beside Plus.
  - Duolingo when energy runs out.
  - Zoom at 40 minutes.
  - Spotify on a skip.
- **Why that moment works.** Superwall reports that paywalls behind a feature are seen less but convert much better, because the user's intent is high.
- **How early.** 78–90% of trial starts happen on install day (RevenueCat 2026), so the free limit must be reachable in the first session.
- **A sealed preview** shows what paying unlocks: Tinder's blurred Likes You, LinkedIn's three latest viewers, Canva's watermarked items.
- **Paying lifts the limit at once.**
- **Renewals** depend on reminders, grace periods and retries. Billing failures cause 15–32% of cancellations (RevenueCat 2026). In India, RBI requires a notice 24 h before each recurring charge.
- **Hard paywall or freemium.** By day 35, hard paywalls convert 10.7% of downloads to paid against freemium's 2.1%. Wingman stays freemium (owner: free users get 10–20 applications a day).

**5.2 The loop as built**

1. **Free is quiet.**
   - The feed has no stats strip (owner, 9 Dec: too much to read above a card).
   - The top bar's usage pill shows "N left" only from 5 left. This is the existing UsagePill; its cap is now the plan's, 12 on Free.
2. **The 13th right swipe is the ask** (Tinder's out-of-likes).
   - The swipe is refused before anything is recorded (4.5), and the card comes back on top.
   - The sheet says "This one can go now with Pro" and names the job.
   - The jobs Pro unlocks are the main content (owner, 9 Dec: "show how many more jobs exactly match the resume"):
     "N more jobs match your resume today", then the best four by score (role, company and city, score, why it fits),
     fully readable with only applying locked, and "See all N" to `/feed/matches`. A lock makes that job the subject.
   - It shows when the free applications refill ("12 more free at 5:30 am, in 6 h 12 m"; the cap resets at midnight UTC), and the price.
3. **The end of the day's set asks the same way once the 12 are used.**
   - "Keep going" is replaced by the same count, four jobs and "See all", then "Keep applying with Pro" and the refill time.
   - `/feed/matches` lists them all, best score first, with "Get Pro" pinned above the tab bar.
   - N is the user's whole ranked list (every unswiped job over the match floor, `rankedFeed`), so it agrees with the deck.
   - While the 12 are not all used, "Keep going" stays.
   - The ask comes only at the real limit: never on opening the app, never on a timer.
4. **The price is anchored on time.** ₹399 a month, about ₹13 a day, and "N forms by hand is about H hours" at 20 minutes a form.
5. **Low risk, said plainly.**
   - "Cancel anytime, Pro stays until the date you paid for. Renews monthly at ₹399."
   - No fake scarcity and nothing pre-ticked. The refill time is a fact, not a sales timer.
6. **The payoff comes at once.**
   - The refused job is remembered on the device: id, title and company only, in sessionStorage.
   - Back from checkout as Pro, the first button is "Send it to {company} now".
   - The next swipes go out with no limit.
7. **Every other outcome gets one clear screen.**
   - Pending, failed and closed checkouts each get a screen on `/pro` that says first whether any money moved.
   - Account → Plan shows the renewal date and Manage payment (Dodo's portal).
   - Cancel is a plain row; its confirm sheet names the paid-through date.
   - A cancelled Pro shows Resume. A renewal on hold shows "Update payment".

**Not built, each needing the owner's call (11):**

- A free trial. 5–9 day trials convert 37.4% to paid, against 25.5% for 4 days or less.
- An intro price.
- An annual plan.
- A one-day "+12 today" pack.
- A pause offer in the cancel flow.
- Rewind (take back a left swipe) as a Pro perk.
- Queueing the refused job for tomorrow's free 12.

**Screens:** `design/pro.html`.

## 6. API

| Route | Auth | Answer |
|---|---|---|
| `GET /api/billing` | session | `{ plan, status, paidThrough, cancelAtPeriodEnd, usedToday, freePerDay, enabled }` |
| `POST /api/billing/checkout` | session + profile | `{ url }`; 409 `already_pro`; 429; 502 `provider_unavailable` |
| `GET /api/billing/return?attempt=` | session | 303 to `/pro?state=…` |
| `POST /api/billing/webhook` | Dodo signature | 200 / 401 / 500 |
| `POST /api/billing/cancel`, `/resume` | session | the new `GET /api/billing` body |
| `POST /api/billing/portal` | session | `{ url }` (Dodo's customer portal: payment method, invoices) |
| `GET /api/billing/matches` | session | `{ total, jobs: [{ id, title, company, city, score, reason, logoUrl }] }` (the jobs Pro unlocks, best 60) |

Refusals from `swipeRight` reach the client as `{ error: "blocked", rule: "free_plan_daily_limit" }`, which opens the
upgrade sheet.

## 7. Testing

- `scripts/billing-signature-test.ts` (pure): good signature; wrong secret; tampered body; old and future timestamp;
  several signatures, one good; a rotated pair of secrets; missing headers; `whsec_` prefix or not.
- `scripts/billing-entitlement-test.ts` (pure): every status, `paidThrough` past and future, stale active, two rows.
- `scripts/billing-webhook-test.ts` (database, Dodo API faked by a stub): duplicate delivery; out-of-order (`active`
  after `cancelled` → the fetched state wins); unknown user; failed fetch → 500 then a retry → 200; `payment.failed`
  marks the attempt; `on_hold` → Free; `renewed` moves `paidThrough`; cancelled at period end stays Pro until then.
- `scripts/billing-gate-test.ts` (database, queue held): a Free test user sends 12, the 13th is refused with
  `free_plan_daily_limit` and nothing recorded; after a synced `active` subscription the 13th goes; `PRO_PLAN` unset →
  no cap; `applyToAll` stops at the allowance.
- `scripts/billing-e2e.ts` (Dodo test mode, a tunnel): creates a checkout for a test user, prints the URL; after the
  test card is paid in the browser, waits for the webhook and checks Pro; then: decline card → `failed`, renewal
  failure card + `next_billing_date` brought forward → `on_hold` → Free, cancel at period end, resume, immediate
  cancel; cancels every test subscription at the end so test renewals stop.

## 8. Rollout

1. Migration (additive, `migrate deploy`), code behind `PRO_PLAN` unset: production unchanged.
2. Owner approves `design/pro.html`; UI built (B6, B7).
3. Live mode: copy the product to live, create the live webhook endpoint for `https://<prod>/api/billing/webhook`,
   set the live env on Vercel and the worker, `PRO_PLAN=1`. One real ₹399 payment by the owner, then a refund.

## 9. Risks

- UPI mandates settle late (up to 48 h): the pending state and the webhook carry it; the user is not charged twice
  because a second checkout is refused while an attempt is open or a subscription is pending.
- A renewal on an Indian mandate is `processing` for up to 48 h, and Dodo moves `next_billing_date` a month on when
  it starts the charge (seen 9 Dec: renewal at 11:15, next date 9 Jan, payment still processing). The user keeps Pro
  meanwhile; a failed charge then arrives as `payment.failed` / `subscription.on_hold` and they are Free. Accepted:
  it matches Dodo's own state, and a user is never cut off for a charge that is still going through.
- A user pays twice (two devices, both past the 30-minute reuse): the report finds it; refund by hand.
- The free allowance read as "applies" vs "picks": the cap counts applications, the copy says "12 applications a day".
- Dodo test renewals keep running after tests: the e2e script cancels what it made.

## 10. Tasks

[TASKS.md](TASKS.md): B1 → B8.

## 11. Decisions closed with the owner (9 Dec)

1. Provider: Dodo Payments; test key given 9 Dec (local `.env` only).
2. Price: ₹399 a month, unlimited applies; Free: 10-20 applies (12 a day here, one rule to change).
3. Design first: the paywall is drawn and waits for the owner's OK; the backend is built and tested meanwhile.

Open: Free's 12 a day vs a monthly allowance; a no-tap "apply for me" consent for Pro (today: one tap a day).

## 12. Sources

- Paywall research (9 Dec): techcrunch.com/2015/03/12/hate-it-or-love-it-tinders-right-swipe-limit-is-working ·
  tinder.com/faq · blog.duolingo.com/duolingo-energy · linkedin.com/help/billing/answer/4508 ·
  revenuecat.com/state-of-subscription-apps-2026 · adapty.io/state-of-in-app-subscriptions-report ·
  superwall.com/blog/what-is-a-mobile-app-paywall · rbi.org.in/Scripts/NotificationUser.aspx?Id=13374

Dodo docs (docs.dodopayments.com: Subscription Integration Guide, Webhooks, Test Mode, Testing Process, API reference
for checkouts, subscriptions, customers, webhooks), read 9 Dec; `lifecycle.ts`, `history.ts`, `rules.ts`, `daily.ts`.
