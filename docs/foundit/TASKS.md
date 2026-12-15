# Foundit tasks — connect first, then the direct apply

The task file for [TDD.md](TDD.md). Root [docs/TASKS.md](../TASKS.md) lists these one line each. Mark `[~]` / `[x]` here first, then on the root line. The reader (F1) and the discovery feed (F2) wait on the owner's answer to [11](TDD.md#11-open-questions-for-the-owner); F5 and F6 are in [13.6](TDD.md#136-tasks-proposed).

<a id="f4"></a>
### [x] F4 — Foundit connect: mobile + OTP on Foundit's own page, sealed; then the V1 check
Do: `apply/sites/foundit.ts` (`sendLoginCode`, `enterLoginCode`, `waitForSignIn`, `confirmSignedIn` by the page's own `rioMe`), Foundit in `sources/sites.ts` `SITES` and `apply/sites/drivers.ts` (reader and apply `null`), reader-only in `lib/site-flags.ts`, `scripts/foundit-otp-test.ts`, `scripts/foundit-v1-check.ts` (read-only: `rioMe` and `canJobApply` from the worker with the sealed jar through the user's proxy). Shown to users only with `ENABLE_FOUNDIT=1`.
Design: [13.2 verdict](TDD.md#132-verdict-on-the-three-tests) · [13.5 Before any real apply](TDD.md#135-before-any-real-apply-needs-the-owners-go) · ARCHITECTURE §6.20.
Built 14 Dec, offline check PASS: `foundit-otp-test` (15 checks: the OTP form against a page laid out like the login bundle, Foundit's own refusals without digits, the account choice as the person's step, the wait confirmed by `rioMe`). The real signed-out login has `#userName`, `#loginSubmit`, "Login via OTP".
**Done when:** `foundit-otp-test` PASS; the owner's real code connect leaves the connection `connected` with the session sealed and the worker log holding no code, number or page content; `foundit-v1-check` prints `rioMe: 200`, not Akamai's refusal (or the refusal is recorded in TDD 13.5 and F5 becomes browser-only).
Done 14 Dec: the owner's real OTP connect from this laptop (`scripts/foundit-connect.ts`, IPRoyal session per user) → `connected`, named, 14 `foundit.in` cookies sealed; its log holds no code, number or page text. V1 from Node through the proxy, no browser: `rioMe` 200 (1.4 KB); no Akamai refusal; its `canJobApply` turned out to APPLY (job 70275122 sent; TDD 13.7), so it is out of the check; about 17 KB of proxy a request (TLS handshake included). Akamai renewed `ak_bmsc` only (dropped). Changed: `apply/sites/foundit.ts`, `sources/sites.ts`, `apply/sites/drivers.ts`, `lib/site-flags.ts`, `scripts/foundit-{otp-test,connect,v1-check}.ts`.

<a id="f5"></a>
### [x] F5 — Foundit apply by its own requests (no browser), the mock and the smoke
Do: `apply/sites/founditDirect.ts` (`FounditDirect.apply` = `canJobApply`, which sends; `step` = `jobApply`; `readFounditReply`, `founditAnswer`), `runner.ts runFounditDirect` (Foundit's only path), `jobs/boards.ts` and `config/rules.json` `signed_in_sources.foundit`, `apply/urls.ts` `/mock/foundit`, `app/mock/foundit` (mock.ts and the two service routes), `scripts/foundit-direct-smoke.ts`.
Design: [13.3](TDD.md#133-design-as-docsnaukri-1319-the-parts-that-differ) · [13.7](TDD.md#137-correction-canjobapply-is-the-apply-14-dec).
**Done when:** `foundit-direct-smoke` PASS (sent, screening answered with sources, the date of birth asked, the active profile, the user's own apply blocked, company site and incomplete profile unsent, a lost answer counted as sent once); `naukri-direct-smoke` still PASS.
Done 14 Dec: `foundit-direct-smoke` 16/16 PASS (11 requests to the mock); `naukri-direct-smoke` 10/10 PASS. A lost answer to Apply is sent again: Foundit's DUPLICATE_APPLY then counts as ours.

<a id="f6"></a>
### [ ] F6 — One real Foundit apply on the owner's account, for a job the owner names
Do: `scripts/foundit-live-apply.ts` (stores the job, the owner's swipe through `swipeRight` without the queue, the runner here with the screen worker's env); then Foundit on in the app (`ENABLE_FOUNDIT`, `ENABLE_FOUNDIT_APPLY`, the site-apply worker on this code).
Design: [13.5](TDD.md#135-before-any-real-apply-needs-the-owners-go).
**Done when:** the named job ends `submitted` with Foundit's 200 as the evidence, the bytes through the proxy recorded, and Foundit's own "Applied" list shows it.
14 Dec: job 69819025 (owner's pick) `submitted`: swipe, start, source and submit rules passed; Foundit's 200 in 3.6 s, 20 kB through the proxy, no questions. The swipe needs the job's tags and vector (score 35 without them). Open: Foundit's Applied list not yet checked; Foundit on in the app.

<a id="f7"></a>
### [~] F7 — Foundit jobs from jobsinblr, in the feed, applied from a swipe
Do: `jobs/fetchers/jobsinblrFoundit.ts` (Foundit job id, the listing), `founditDirect.ts` (`detail`, `founditTakesApply`: Foundit's own job details, a read), `scripts/import-jobsinblr-foundit.ts` (the last `--days` of jobsinblr's Foundit jobs on the user's tracks, kept only when Foundit takes the apply itself; `--write` stores them), `lib/queue.ts` `apply-direct` (Foundit's applies, no browser) and `worker/index.ts --only=direct`.
Design: [13.3](TDD.md#133-design-as-docsnaukri-1319-the-parts-that-differ) · [13.7](TDD.md#137-correction-canjobapply-is-the-apply-14-dec).
**Done when:** the owner's matched Foundit jobs of the last 2 days are in his feed in the local app, and swipes on them end `submitted` by the direct worker, with Foundit's 200 as the evidence.
15 Dec: jobsinblr's last 2 days gave 2 of 208 Foundit-direct (23 MB of detail reads), so jobs come from Foundit's own search (`scripts/import-foundit-search.ts`, `jobs/fetchers/founditSearch.ts`): 7 days, 1,297 rows, 4 kept, 8.7 MB. Swipes in the local feed: Mepa2z, Muthoot Fincorp, CompuPlus `submitted` by `--only=direct` (Foundit 200, 3.9-6.1 s, 18-23 kB each); the paced one waited 171 s and went at 04:33:22, 3 s before older workers' reaper would count it stale. Open: deploy so every reaper knows `apply-direct`.
