# Phase B tasks: Wingman Pro, paid through Dodo Payments

The task file for [TDD.md](TDD.md). Root [docs/TASKS.md](../TASKS.md) lists each task on one line. Mark `[~]` / `[x]`
here first, then on the root line. Order: B1 → B8; B6 builds the researched paywall loop (owner, 9 Dec); B7 waits.

<a id="b1"></a>
### [x] B1 — Billing data model and the Dodo client
**Do:** `prisma/schema.prisma` (`Subscription`, `CheckoutAttempt`, `BillingEvent`, `User.billingCustomerId`), a
migration applied with `migrate deploy`; `src/modules/billing/{dodo,signature,entitlement,index}.ts`;
`scripts/billing-signature-test.ts`, `scripts/billing-entitlement-test.ts`.
**Design:** [4.1](TDD.md#41-components) · [4.2](TDD.md#42-data-model-migration-billing-additive) · [4.3](TDD.md#43-checkout-return-and-entitlement).
**Done when:** the migration is applied; both tests print PASS (every signature and entitlement case in TDD 7).

Done 2026-12-09: migration `20261209000000_billing` applied (`migrate deploy`); signature test 17 cases, entitlement 17, both PASS. `prisma/schema.prisma`, `modules/billing/{dodo,signature,entitlement}.ts`, product `pdt_0Nthc1PAXoSisRT0lBmas` in test mode.

<a id="b2"></a>
### [x] B2 — Checkout, return, webhook, manage
**Do:** `src/modules/billing/{checkout,webhook,sync,manage}.ts`; `src/app/api/billing/{route,checkout,return,webhook,cancel,resume,portal}`;
`scripts/billing-webhook-test.ts`; account deletion cancels a renewing subscription.
**Design:** [4.3](TDD.md#43-checkout-return-and-entitlement) · [4.4](TDD.md#44-webhooks) · [4.7](TDD.md#47-security-failures-observability) · [6](TDD.md#6-api).
**Done when:** `billing-webhook-test` PASS (duplicate, out of order, unknown user, failed fetch then retry, payment
failed, on hold, renewed, cancel at period end).

Done 2026-12-09: `billing-webhook-test` 36 checks PASS (plus forged return, Dodo down at checkout and at a webhook, pending blocks a second checkout, reconcile heals, deletion cancels at Dodo). `modules/billing/{checkout,webhook,sync,manage}.ts`, `app/api/billing/*`, `modules/account` cancels first.

<a id="b3"></a>
### [x] B3 — The free allowance in the swipe
**Do:** `src/modules/apply/lifecycle.ts` (`swipeRight`, `applyToAll`), `src/modules/governance/rules.ts`,
`config/rules.json` (`free_applies_per_day`), `scripts/billing-gate-test.ts`; ARCHITECTURE §6.28, §7, §11.
**Design:** [4.5](TDD.md#45-the-plan-cap-in-swiperight) · [4.8](TDD.md#48-env-11).
**Done when:** `billing-gate-test` PASS: Free sends 12, the 13th is refused with nothing recorded, Pro sends past 12,
`PRO_PLAN` unset has no cap; `guards-test` and `apply-matching-test` still PASS.

Done 2026-12-09: `billing-gate-test` 10 checks PASS (12 sent, 13th refused with 0 rows written, Pro sends past 12, on hold back to the cap, applyToAll holds under the allowance, unset = no cap); guards (against its pre-rename fixture email) and apply-matching PASS. `lifecycle.ts`, `rules.ts`, `rules.json`, ARCHITECTURE 6.28, 7, 11.

<a id="b4"></a>
### [~] B4 — End to end in Dodo test mode
**Do:** `scripts/billing-e2e.ts`, `scripts/billing-report.ts`, the reconcile in the worker (`reconcileStale`, hourly).
**Design:** [7](TDD.md#7-testing) · [4.7](TDD.md#47-security-failures-observability).
**Done when:** on localhost through a tunnel: a test user pays with the test card, the webhook makes them Pro and the
13th swipe goes; decline → failed attempt, still Free; renewal failure → on hold → Free; cancel at period end stays Pro
until the date; resume; every test subscription cancelled at the end.

<a id="b5"></a>
### [x] B5 — The paywall, drawn for the owner's OK
**Do:** `design/pro.html` (light and dark, 390 px): feed strip, after-picks unlock, locked matches, upgrade sheet,
payment states, Account → Plan, weekly results.
**Design:** [5](TDD.md#5-ui-the-paywall-loop-owner-9-dec-research-how-apps-reveal-the-premium-thing-then-build-it).
**Done when:** the owner says OK on the design.

Done 9 Dec: three rounds (stats strip off the feed; the researched loop; the unlocked jobs listed), owner OK on the
third. `design/pro.html`, artifact UZ9W1TMTVv6rU5voDLxzpc.

<a id="b6"></a>
### [x] B6 — The paywall in the app
**Do:** the feed strip and end card, the upgrade sheet, `/pro` (return states), Account → Plan, the refused-swipe
sheet; behind `PRO_PLAN`.
**Design:** [5](TDD.md#5-ui-the-paywall-loop-owner-9-dec-research-how-apps-reveal-the-premium-thing-then-build-it) · `design/pro.html` as approved.
**Done when:** at 390 px light and dark the screens match the approved design; a test user upgrades from the sheet in
test mode and comes back Pro.

Done 9 Dec: a Free test user at 12; the refused 13th swipe opens the sheet with its 23 real matches; Dodo test UPI from
the sheet; back Pro, "Send it to Faveo now" sent (200). `components/pro/*`, `feed/matches`, `pro/`, `account/plan-section`,
`api/billing/matches`, `billing/matches.ts`, `price.ts`; the end-of-set ask is built but not seen live (no daily set).

<a id="b7"></a>
### [ ] B7 — Pro applies to every strong match
**Do:** `applyToStrongMatches` (`lifecycle.ts`), the "Apply to all N" tap, the weekly results on Applications.
**Design:** [4.6](TDD.md#46-pro-apply-to-every-strong-match-after-the-ui-is-approved).
**Done when:** a Pro test user's tap sends today's strong matches best first under the caps; a Free user gets the sheet.

<a id="b8"></a>
### [ ] B8 — Live mode, switch-on
**Do:** the runbook in [DEPLOY.md 5b](../DEPLOY.md#5b-payments-wingman-pro-through-dodo-payments-phase-b-b8): test data cleared, merge, live
product and webhook endpoint, live env on Vercel and the worker, one real payment, `PRO_PLAN=1`.
**Design:** [8](TDD.md#8-rollout).
**Done when:** the owner's real payment makes them Pro in production and is refunded.
