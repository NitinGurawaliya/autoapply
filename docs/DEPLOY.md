# DEPLOY — Wingman (web on Vercel or Cloudflare, worker on a container host)

Two services, one database:

```
Browser ──> Vercel (Next.js web + API) ──> Neon Postgres <── Worker (Docker + Chromium)
                       enqueue (pg-boss) ─────────┘            polls queue, runs Playwright
```

The web app never runs a browser. The worker is the only place Playwright runs. They talk only through Neon (jobs, applications, answers, pg-boss queue). Nothing here has been deployed yet; treat the first deploy as a test.

The worker must run all the time: without it there is no job fetch (every 3 h), no discovery of new companies (daily), no new-match push and no applying. Every setting is listed in `.env.example`.

## 0. Before you start (changes to the repo)

1. **Prisma client on Vercel.** Done (11 Oct): `"postinstall": "prisma generate"` in `package.json`.
2. **Long resume parsing.** Done (11 Oct): `export const maxDuration = 60` in `src/app/api/profile/resume/route.ts`.
3. **Schedules.** Done: the worker registers them on start (`src/worker/schedule.ts`): ingest `INGEST_CRON` (default every 3 h, last `INGEST_DAYS` = 60 days) and discovery `DISCOVER_CRON` (default 01:30 UTC daily). Look for `ingest scheduled: ...; discovery ...` in the worker log after deploy.
5. **Rules file.** Done: `config/rules.json` ships with every route (`outputFileTracingIncludes` in `next.config.ts`).
6. **Browser push keys.** Generate one pair once: `npx web-push generate-vapid-keys`; set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (`mailto:` you) on web and worker, the same pair on both. A new pair later means every user turns notifications on again.
4. **Rotate secrets you pasted anywhere** (database password, API keys) before going live, and never commit `.env`.

## 1. Neon (database)

- Keep the project you have. Copy both URLs:
  - `DATABASE_URL` = **pooled** (`-pooler` host). Used by the web app.
  - `DIRECT_URL` = **direct** host. Used by migrations and pg-boss (web and worker).
- Apply migrations to production **once, from your laptop**, never from Vercel:
  ```bash
  npx prisma migrate deploy
  npm run seed
  ```
- pg-boss creates its own `pgboss` schema on first start. Both services connect with `DIRECT_URL`.
- Neon free tier suspends idle databases; the first request after a pause is slow and can time out. Expect occasional "can't reach database" and retry.

## 2. Google OAuth

In Google Cloud Console, edit your OAuth client:
- Authorized JavaScript origin: `https://<your-domain>`
- Authorized redirect URI: `https://<your-domain>/api/auth/callback/google`
- Keep the localhost entries for development.
- If the consent screen is in "Testing" mode, only listed test users can sign in. Add yourself, or publish the app.

## 3. Web on Vercel

1. Push the repo to GitHub. Import it in Vercel (framework: Next.js, root: repo root).
2. Environment variables (Production):

   | Name | Value |
   |---|---|
   | `DATABASE_URL` | Neon pooled URL |
   | `DIRECT_URL` | Neon direct URL |
   | `AUTH_SECRET` | `npx auth secret` output |
   | `AUTH_URL` | `https://<your-domain>` |
   | `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET` | from Google |
   | `OPENAI_API_KEY` | your key |
   | `OPENAI_MODEL` | `gpt-4o-mini` (optional) |
   | `STORAGE_DRIVER` | `postgres` |
   | `ADMIN_EMAILS` | your own email, so only you can trigger a manual ingest |
   | `ENABLE_MOCK_FORM` | leave unset in production; `1` only on a staging deploy used for the end-to-end test |
   | `APP_URL` | `https://<your-domain>` (links in notification emails, share links and their preview cards; worker too) |
   | `SHARE_LINKS` | `1` to switch on the public share pages `/j/...` (docs/share/TDD.md); unset, they answer 404 |
   | `NOTIFY_WEBHOOK_URL`, `NOTIFY_WEBHOOK_SECRET` | optional, only if you want "needs you" emails (worker) |
   | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | browser push (step 0.6); web and worker |

3. Deploy. Check: `/sign-in` loads, Google sign-in returns to `/onboarding/resume`, resume upload parses.
4. The worker's settings (`APPLY_CONCURRENCY`, `STEALTHY_*`) are not needed on Vercel.
5. Resumes are stored in Postgres (`FileBlob`). Vercel limits request bodies to about 4.5 MB, which is fine for resumes.

## 3b. Web on Cloudflare Workers (instead of Vercel, 17 Dec)

Design: ARCHITECTURE 6.30. Needs the Workers Paid plan ($5 a month): the free plan's 10 ms a request is too little.

1. `npx wrangler login` (the owner's Cloudflare account).
2. Make the pieces once and put the two ids in `wrangler.jsonc`:
   - `npx wrangler kv namespace create wingman-pages` (its `id`). Made 17 Dec, with the other two.
   - `npx wrangler d1 create wingman-tags` (its `database_id`)
   - `npx wrangler hyperdrive create wingman-db --connection-string "<DIRECT_URL>" --caching-disabled` (its `id`). Caching off matters: with it on a page can show answers up to a minute old.
3. Secrets: the same names and values as on Vercel, without `DATABASE_URL` and `DIRECT_URL` (Hyperdrive has the database), in a JSON file outside the repo, passed to the deploy with `--secrets-file` and deleted after. `AUTH_SECRET` must be a long random value.
4. Build from a checkout with **no `.env` file**: the build copies every `.env*` it finds into what is uploaded. The switches and `NEXT_PUBLIC_*` values the built pages show (`COMPANY_PAGES`, `SEARCH_PAGES`, `SHARE_LINKS`, `GUEST_ONBOARDING`, `PHONE_SIGNIN`, `APP_URL`) must be set in the shell that builds.
5. The build also needs `DATABASE_URL` in the shell (the sitemap counts the jobs; it is not written into the upload). Deploy: `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=postgres://none:none@localhost:5432/none npx opennextjs-cloudflare deploy -- --secrets-file <file>` (the tool asks for a local address it never uses). It answers on `https://wingman.hopesalive-1947.workers.dev`. Try it there first: add that address to the Google sign-in client (step 2) and to `SOURCE_STREAM_ORIGINS` on the worker that streams sign-ins.
6. Move the domain: add the site in Cloudflare, change the nameservers at Namecheap, then give the Worker `fuckjobboards.mom` and `www` as custom domains. Until then the domain still points at Vercel.
7. Turn on Security > Bots > block AI bots. Leave Bot Fight Mode off until WhatsApp's calls to `/api/whatsapp/webhook` are seen to pass.

On a laptop: `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=<DIRECT_URL> npm run cf:preview` runs the built app in Cloudflare's own runtime.

## 3c. Web from a computer that stays on (owner, 17 Dec)

Design: ARCHITECTURE 6.31. Settings as on Vercel in `.env`, with `APP_URL=https://www.fuckjobboards.mom` and `AUTH_URL` the same (the address Google sign-in knows; without `AUTH_URL` Google is sent back to localhost; the bare domain forwards to it), `BEHIND_CLOUDFLARE=1`, a long random `AUTH_SECRET`, and `SOURCE_STREAM_SECRET` and `BROWSER_STATE_KEY` as on the Naukri worker.

1. `npx next build`, then `scripts/start-website.ps1`: the website on 127.0.0.1:8799 and the tunnel, each started again when it stops. A shortcut to it in the Startup folder starts it when the owner signs in to Windows, not before. Logs: `swipeapply-tasks/logs/website.*.log`, `tunnel.*.log`.
2. The tunnel `wingman-website` (Cloudflare account, free) sends `www.fuckjobboards.mom` and `fuckjobboards.mom` to that port. Its key is in `swipeapply-tasks/website-tunnel.token`, never in the repo.
3. The domain in Cloudflare (Free): `www` and the bare name as proxied CNAMEs to `<tunnel id>.cfargotunnel.com`, Cloudflare's nameservers set at Namecheap. Namecheap's own email forwarding stops with that.
4. WhatsApp's and Dodo's webhooks point at `https://www.fuckjobboards.mom/api/...`. `SOURCE_STREAM_ORIGINS` on the Naukri worker names both addresses.
5. A new version: `npm run deploy` (scripts/deploy.ps1), never a build beside the running site (18 Dec: a build under a live `next start` wiped `.next`). It checks both env files by name (scripts/env-check.ts), waits for running applications, puts this folder and `autoapply-worker` on origin/main (detached; no work ever happens in either), stops both, installs or migrates only what changed, builds, starts both from their Startup shortcuts and rebuilds the Naukri container. `-SkipContainer` leaves the container.
6. Payment settings (`PRO_PLAN`, the four `DODO_*`, `NEXT_PUBLIC_PRO_PRICE_INR`) live in this folder's `.env` and the worker's, not on Vercel. The price is fixed at build time: a price change needs `npm run deploy`, not a restart.

## 4. Worker (Docker on Railway / Fly / a VM)

Use the official Playwright image so Chromium and its system libraries are present. **The image tag must match the installed Playwright version (1.63.0).**

`Dockerfile.worker` is in the repo (Playwright 1.63.0 image, `npm ci`, runs `node --import tsx src/worker/index.ts`, one process, so a stop signal reaches the worker once, browser profiles under `/data/browser-profiles`). Locally:

```bash
docker build -f Dockerfile.worker -t wingman-worker .
docker run --init --env-file .env -v swipeapply-profiles:/data/browser-profiles wingman-worker
```

- `npm run worker:prod` runs `tsx` without watching (`npm run worker` is `tsx watch`, for development).
- The worker needs the same variables as the web app except the `AUTH_*` ones, plus `VAPID_*` and `APP_URL`. Without a screen it reads jobs only: every application runs in the stealthy Chrome, a visible window, so applications go to a worker on a computer with a screen (`npm run worker:prod`).
- No volume is needed: since T100 users' browser cookies are kept in the database (`browser-state/` files), so any worker replica can run any user. `/data/browser-profiles` holds only the pid lock.
- A restart is safe: an application cut off before Submit is picked up again by the next worker (up to twice); one cut off after Submit is marked "may have been sent, check your email", never sent twice.
- Parallelism: set `APPLY_CONCURRENCY` (default 3, max 24 per worker). Budget about 0.5 GB RAM per concurrent run plus headroom, so 3 runs want roughly 2 GB. A run waiting for a security code holds a slot for up to 10 minutes. More simultaneous submissions from one cloud IP may raise how often the employer asks for a verification code.
- Several replicas are safe for the queue and the per-user submit lock (it lives in the database), and each runs the stale-run reaper. Still start with **one replica** until the first end-to-end test passes. Two workers are safe for the queue, but run them only after the first end-to-end test passes.
- Give it at least 1 GB RAM (Chromium) and keep it always on (no scale-to-zero): it holds a browser open while it waits for a security code.
- Railway: New Project → Deploy from GitHub → set the Dockerfile path to `Dockerfile.worker` → add the variables. Fly: `fly launch --dockerfile Dockerfile.worker`, `fly secrets set ...`, `fly scale count 1`.
- Check the logs for `worker listening for apply and ingest`, then `<your-domain>/api/health`: `"worker": "up"` (the worker beats every minute), `lastIngest` within 3 hours, `lastDiscovery` within a day. It answers 503 when no worker has beaten for 5 minutes: point an uptime monitor at it.

### The worker that applies (a computer with a screen)

Since 18 Nov every application runs in the stealthy Chrome (SeleniumBase, ARCHITECTURE.md 6.21), a visible window: the worker fills the form and presses Submit, and a challenge the board still shows (an image CAPTCHA, a bot check) waits in that window for the person at the computer (15 minutes, then not sent). So the worker that applies runs on your own computer with Python and SeleniumBase installed: `npm run worker:prod`. Its first log line says `worker listening for apply (x3) and ingest`; a worker without a screen says `ingest only`.

The default Docker image has no Python, so the stealthy Chrome cannot start in it: run it without a display (ingest only). Given the host's display (the old WSLg mounts), a container would take applications and fail to open the window on each, so do not mount one.

**The screen image (K10a, 24 Nov): a worker that applies, in the cloud.** `docker build -f Dockerfile.worker --target screen -t wingman-screen .` adds Xvfb (a screen in memory), Python and SeleniumBase 4.58.0, and runs as the image's non-root user; `scripts/screen-entrypoint.sh` starts the screen and then the worker, so it takes applications, Naukri sign-ins, reads and applies like `npm run worker:prod` on a laptop, with nobody at a screen. Run it with `docker run --init --shm-size=1g --security-opt seccomp=unconfined --env-file worker.env -p 8787:8787 wingman-screen` (Chrome keeps its own sandbox, which needs the namespaces Docker's default seccomp profile blocks: without the flag every Chrome dies at start, and the entrypoint says so; the env file has no quotes around values, since Docker keeps them); put the relay's port behind https (the host's domain or a tunnel) and set `SOURCE_STREAM_PUBLIC_URL` to that address. Budget about 0.5 GB of RAM per stealthy Chrome at once (`APPLY_CONCURRENCY`); a 4-CPU, 8 GB server runs about 6. Its own address is a data centre's: Naukri traffic goes through each user's proxy (K7); other boards are measured on it before they move (a challenge it meets waits for a person, as on the laptop). Check inside it: `docker run --rm --init --shm-size=1g --security-opt seccomp=unconfined --env-file worker.env wingman-screen npx tsx scripts/naukri-stream-smoke.ts`.

**Keeping it running (20 Nov).** The worker stops when the computer sleeps, restarts or loses its network for good, and applications wait on `apply` until it is back (19–20 Nov: about 8 hours twice). `scripts/start-apply-worker.ps1` starts it and starts it again after any stop (15 s later); one copy at a time, and it cannot see a worker you started by hand, so stop that one first. `-Check` tests it without starting anything. To run it when Windows starts, once, on that computer: press Win+R, type `shell:startup`, make a shortcut there with the target `powershell -NoProfile -WindowStyle Minimized -File "<repo folder>scriptsstart-apply-worker.ps1"`, and in Windows power settings keep the computer from sleeping while plugged in. The Docker worker needs Docker Desktop running: turn on its "Start Docker Desktop when you sign in" setting (the container restarts by itself).

### Streamed Naukri sign-in (K8)

A phone user signs in to Naukri on a page streamed from a worker with a screen (ARCHITECTURE 6.20). The phone talks to that worker directly, so it needs an https address of its own: set `SOURCE_STREAM_PORT` (the relay's port, e.g. 8787) and `SOURCE_STREAM_PUBLIC_URL` (the https address that reaches it: the host's domain, or a tunnel such as Cloudflare Tunnel in front of a computer at home), and `SOURCE_STREAM_SECRET` (32+ random characters) on the worker and on Vercel alike. The worker logs `relay: streamed sign-ins served on :8787 as https://...` when it starts. A worker without these opens the sign-in on its own screen instead (K1), which only someone at that computer can use. Every worker with a screen takes `source-connect`, so while a streaming worker serves phone users, a laptop worker running this code would take some of their sign-ins and show them on the laptop; until K10 moves Naukri to cloud workers, run the Naukri code on the streaming worker only.

### Shared Hirist reader (K17)

Set `HIRIST_READER=1` on the worker with a screen that runs `--only=sources` (the same container as Naukri's: windows are one at a time, so the two readers never overlap). Load the company buckets once: `npx tsx scripts/naukri-company-buckets.ts <naukri-companies.csv> --site hirist --write`. Pace and caps are `shared_readers.hirist` in `config/rules.json`; a check or a refusal pauses the Hirist reader 24 hours and moves it to a new proxy address. Hirist stays off for users until `ENABLE_HIRIST=1` (web app and worker), which waits for the connect (K18).

### Naukri on the owner's laptop (K21-K25, owner 2 Dec)

Until one laptop is not enough (about 15 Naukri users), Naukri runs on the owner's laptop (ARCHITECTURE 6.20, "Owner's laptop host"):

1. **The container (K21).** `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\naukri-container.ps1` builds the screen image from the clean `autoapply-worker` checkout of main and replaces `wingman-naukri`. Its env file is `C:\Users\USER\swipeapply-tasks\naukri.env` (outside the repo; never commit it): it carries `LLM_PROVIDER=vertex` and `VERTEX_SA_FILE=/secrets/vertex-sa.json` (the key mounted read-only from `.secrets\vertex-sa.json`). The script refuses while a Naukri or Hirist apply or a sign-in is running.
2. **The relay on a public address (K22): Tailscale Funnel.** Install Tailscale (`winget install Tailscale.Tailscale`), sign in (`tailscale login`, the owner's account), then `tailscale funnel --bg 8787`; the first time it prints a link to enable Funnel for the tailnet. It answers at `https://<laptop>.<tailnet>.ts.net` (today `https://desktop-uqp862u.taila9f150.ts.net`) and the Tailscale service keeps it across restarts. In `naukri.env` set `SOURCE_STREAM_PUBLIC_URL` to that address and `APP_URL=<the production app>` (the relay's only allowed Origin), and the same `SOURCE_STREAM_SECRET` on Vercel; then `scripts\naukri-container.ps1 -NoBuild`. The worker logs `relay: streamed sign-ins served on :8787 as https://...ts.net`. Not a Cloudflare quick tunnel (`cloudflared tunnel --url`): it holds the sign-in's event stream until it ends, so the sheet never leaves "Opening Naukri". A named Cloudflare tunnel on the owner's own domain is the alternative. Only a worker with `BROWSER_STATE_KEY` takes sign-ins, so the keyless laptop apply worker leaves them to the container.
3. **Health (K24).** `/api/health` names `applyWorker` and `naukriWorker` (with `ENABLE_NAUKRI=1` on Vercel) and answers 503 when either has not beaten for 5 minutes: put a free uptime monitor on it that alerts the owner.
4. **The laptop (K25).** `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\laptop-server.ps1` (add `-Check` to only report): on mains power no sleep, no hibernate, the lid does nothing; Docker Desktop at sign-in. Left to the owner: Windows signing in by itself after a restart, Windows Update's active hours, the uptime monitor.

### One apply worker in one container (owner, 2 Dec, tried, not in use)

Tried on 2 Dec (Workday, Greenhouse and two Naukri applies went through it); the owner then kept ATS applies on the laptop's own screen (`npm run worker:prod`) and Naukri in `wingman-naukri`. Kept for a VPS later.

`powershell -NoProfile -ExecutionPolicy Bypass -File scripts\worker-container.ps1` runs the same screen image without `--only=sources` as `wingman-apply`: every board's applies (x3) in the stealthy Chrome on Xvfb, Naukri and Hirist sign-ins, runs and applies, the shared readers, the relay on 8787 and the reaper. It replaces both `wingman-naukri` and the laptop's `npm run worker:prod`, so stop the laptop's launcher (and its Startup shortcut) first: two apply workers split the queue. Env file `C:\Users\USER\swipeapply-tasks\allinone.env` (outside the repo) = `naukri.env` plus `ACCOUNTS_KEY`, `INGEST_MODE=off`, `DISCOVER_CRON=off`, `BOARD_DAY_CRON=off`, `WORKER_NAME=wingman-apply`; browser profiles on the volume `swipeapply-data`. It beats as `wingman-apply` and `wingman-apply:sources`, so `/api/health` sees both workers. The same command runs on a VPS; there the address is a datacenter one (the trial on the laptop does not test that). The Workday browser read stays on the Windows task.

### Shared Naukri reader (K14)

Naukri's jobs are read once for everyone by our own signed-out reader (ARCHITECTURE 6.20 "Shared reader"). Set `NAUKRI_READER=1` on the worker with a screen that runs `--only=sources` (the Naukri container) and on the web app (it hides "Find jobs now"); unset, each connected user's own account reads as before (K2). The worker then keeps a `reader-plan` tick every 20 minutes and works `reader-run`; nothing else to schedule. It needs the same `SIGNED_IN_PROXY_URL` as the sign-in (the reader takes a proxy address of its own from it, never a user's) and the migration `20261127090000_reader_buckets`. Load the company buckets once from the owner's names file: `npx tsx scripts/naukri-company-buckets.ts <naukri-companies.csv> --write` (it checks the file is the approved one). Pace and caps are `shared_readers` in `config/rules.json`; a check or a refusal pauses the reader for `pause_hours_after_challenge`. To switch it off, unset `NAUKRI_READER` and restart that worker: the tick and windows stop, buckets stay in the database.

### Scheduled jobs on GitHub Actions (discovery and ingest)

`.github/workflows/jobs.yml` (M21) runs ingest every hour at :47 (only companies already due; GitHub dropped 5 of 7 three-hourly slots on 18–19 Nov, so hourly makes a dropped run cheap), discovery daily at 01:30 UTC (one job per board) and the board day at 23:30 UTC, whether or not a worker is up. GitHub runs scheduled workflows from the default branch only, so they start once the file is on `main`; each can also be run by hand (Actions → Discovery and ingest → Run workflow: ingest, discovery with boards, or board-day).

1. Repository → Settings → Secrets and variables → Actions → New repository secret: `DATABASE_URL`, `DIRECT_URL`, `OPENAI_API_KEY`; for new-match pushes also `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `APP_URL`. The same values as the worker's.
2. Run `ingest` by hand once and read its log: companies read per board, jobs embedded, feeds warmed.
3. After two days of green scheduled runs, start every worker with `INGEST_MODE=off`, `DISCOVER_CRON=off` and `BOARD_DAY_CRON=off`. The schedules live in the database, so a worker started without them puts them back; all workers need the same three. The laptop worker then only applies; the Docker worker has nothing left to do.

Minutes: the repository is public, so Actions minutes are free. Each ingest run reads up to 6,000 due companies (2 hours at most). Runs come from GitHub's datacenter addresses, which Workable's rate limit and Workday's bot check treat worse than a home connection.

## 5. End-to-end test (do this before trusting it)

1. Sign in on the production URL with a **test user** and upload a resume.
2. Run the mock path first: the mock form lives at `/mock/greenhouse` on the production URL. The worker must reach it, so a test profile (`isTest=true`) only works if the mock job's `applyUrl` points at your production domain, not `localhost:3000`. Update that Job row (or reseed with the production URL) before testing.
3. Right-swipe the mock job: status should go `queued → inspecting → filling → submitted`.
4. Then one real Greenhouse job you actually want, with a real profile. If a security-code screen appears, the popup should show on the production site; enter the code from the email.
5. Check the worker logs and the `ApplicationEvent` rows if anything stalls.

## 5b. Payments: Wingman Pro through Dodo Payments (Phase B, B8)

The code is safe to merge before any of this. With `PRO_PLAN` unset nobody is capped and no paywall shows. The
billing tables are already in Neon (migration `20261209000000_billing`, applied 9 Dec), so no schema step is needed.

1. **Clear the test data.** These test users hold test-mode subscriptions in the shared database:
   `npx tsx scripts/billing-e2e.ts cleanup --email wingman-pro-e2e-2@example.com`, the same for
   `wingman-demo@example.com`, then `npx tsx scripts/billing-report.ts` (expect 0 active, 0 open checkouts).
2. **Merge.** Merge `claude/pro-payments-9d647a` into `main`; Vercel deploys `autoapply-u74v`.
3. **Dodo, live mode** (dashboard, switched to Live):
   - The business must be verified for live payments.
   - Create the product: "Wingman Pro", subscription, INR monthly, tax inclusive, at the price the app shows. Copy its
     `pdt_…` id. Done 9 Dec through the API at ₹1 (owner: users test at ₹1): `pdt_0Ntj4UyLxWV4inpWTvHVy`, webhook
     `ep_3NFLp871ILRV5XicnfS3kJO2Bpn` to `https://www.fuckjobboards.mom/api/billing/webhook`, every event.
   - Add a webhook endpoint `https://<prod domain>/api/billing/webhook` for every event (at least `subscription.*`,
     `payment.*`, `refund.*` and `dispute.*`). Copy its signing key (`whsec_…`).
   - Create a live API key.
4. **Vercel → Production env**: `DODO_PAYMENTS_API_KEY` (live key), `DODO_PAYMENTS_WEBHOOK_KEY` (the `whsec_…`; two
   keys comma-separated while rotating), `DODO_PAYMENTS_ENVIRONMENT=live_mode`, `DODO_PRO_PRODUCT_ID` (the live
   `pdt_…`), `NEXT_PUBLIC_PRO_PRICE_INR` (the product's price in rupees: `1` now; unset means 399, and checkout refuses
   when it differs from Dodo's price). Check `APP_URL` is the production origin: checkout returns there. Redeploy, since
   `NEXT_PUBLIC_` values are built in.
   - To go to ₹399 later: change the product's price in Dodo and `NEXT_PUBLIC_PRO_PRICE_INR` together, then redeploy.
     Between the two, checkout refuses for at most 10 minutes. A Dodo subscription keeps its own amount, so the ₹1
     testers renew at ₹1 until they cancel (confirm in Dodo before the change).
5. **The worker that applies** (the owner's laptop, `npm run worker:prod`): add `DODO_PAYMENTS_API_KEY`,
   `DODO_PRO_PRODUCT_ID` and `DODO_PAYMENTS_ENVIRONMENT=live_mode` to its `.env`. It then runs the hourly `billing-sync`. Restart it only when no
   application is inspecting or filling. The Docker workers need nothing.
6. **One real payment.** Set `PRO_PLAN=1` on a Preview deploy only, or briefly in Production. Pay ₹399 with the owner's
   own account, then check:
   - `/pro` says "You're on Pro" and Account shows "Renews on …";
   - `billing-e2e.ts status --email <owner>` shows the subscription `active`, its webhook events processed, and no
     webhook for an unknown user.
   Then cancel in Account and refund the payment in Dodo's dashboard.
7. **Switch on.** Set `PRO_PLAN=1` in Production and redeploy. Free users are capped at `free_applies_per_day` (12) and
   see the paywall.
8. **Watch the first days.** Run `npx tsx scripts/billing-report.ts` daily. It counts paying twice, open checkouts,
   failed checkouts by reason, webhooks for nobody, and unprocessed webhooks.

Turning it off: unset `PRO_PLAN` and redeploy. The cap and the paywall go, and existing subscriptions keep renewing at
Dodo. Cancel them in Dodo if Pro is being withdrawn.

## 6. Known risks in production

- **Greenhouse verification.** A cloud IP and a headless browser are more likely to trigger the emailed security code than your laptop. This is likely, not confirmed. The manual code popup is the fallback.
- **Lever and Ashby** adapters are switched off (captcha and spam checks); their jobs are fetched but hidden from the feed.
- **Cold starts / Neon pauses** can fail the first queue call; retry.
- **Browser crashes.** Every error screen sends the crash to `/api/client-error`, logged as `client-error: <boundary> <path> <name>: <message>` with its stack (emails and numbers masked): search Vercel's logs for `client-error`. A page left open across a deploy reloads itself once instead.
- **Monitoring.** `/api/health` for uptime (worker heartbeat, last ingest and discovery); `npx tsx scripts/feed-report.ts` for daily freshness (new India jobs, failing companies, each profile's new matches). Add Sentry later.
- **Discovery yield.** Daily discovery re-checks Greenhouse companies that had too few India jobs (every 14 days) and asks the model for new names; by 11 Oct the model knew few names not already checked (0-2 a day). Most new companies will come with the Lever and Ashby boards.
- **Real applications.** Production submits real applications. Keep `config/rules.json` limits (`max_applications_per_day`, `min_match_score`) on.

## 7. Updating

- Web: push to `main`; Vercel redeploys.
- Worker: a push to `main` that touches the worker builds the image in GitHub Actions and pushes it to Docker Hub (`.github/workflows/worker-image.yml`); the home server picks it up within 5 minutes (section 8). Elsewhere, redeploy the container after any change under `src/modules` or `src/worker`.
- Schema change: run `npx prisma migrate deploy` first, then deploy web and worker.

## 8. Home server (a spare computer instead of a VPS)

The workers run on a computer that stays on, from the image GitHub Actions builds on every push to `main` and pushes to Docker Hub as `<DOCKERHUB_USERNAME>/wingman-worker:latest` (and `:<commit>`). The full setup is in the "Wingman home server" guide; the files are in `deploy/`.

- `deploy/docker-compose.yml`: two workers (`home-1`, `home-2`, 4 runs each), `restart: unless-stopped`, `init: true`, `stop_grace_period: 16m` so a restart or update lets the runs in progress finish (the worker stops taking jobs on SIGTERM and waits for them). Secrets in `deploy/.env.worker` and the image owner in `deploy/.env`, both gitignored (examples: `env.worker.example`, `env.example`).
- Updates: `deploy/update.sh` (`docker compose pull` then `up -d`) every 5 minutes from a systemd timer (`wingman-update.service` and `.timer`). An unchanged image leaves the workers alone. A server set up before the rename (6 Dec 2026) still runs `swipeapply-update.timer` and pulls `swipeapply-worker`: disable that timer, install the new unit files, and pull again once the first push after the rename has built `wingman-worker`.
- These workers have no screen, so they read jobs only. Applications wait on `apply` for a worker on a computer with a screen (`npm run worker:prod` on your own machine).
- GitHub repository secrets: `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN` (write). The home server logs in with a separate read-only token. Keep the Docker Hub repository private: the image holds the code (never the secrets).
- Uptime: point a monitor at `/api/health` (503 when no worker has beaten for 5 minutes).

## Bots and the Vercel limits (16 Dec)

The Hobby plan includes 4 hours of compute a month; over it, Vercel pauses the whole site (402 `DEPLOYMENT_DISABLED`). What the code does about crawlers is in ARCHITECTURE 6.23 "Saved copies and crawlers". In the Vercel dashboard, project `autoapply-u74v`:

- Firewall > Rules > Bot Management > AI Bots: set AI Crawlers to Deny, then Review Changes > Publish. Blocked requests never reach our code.
- Leave Bot Protection on Log, not Challenge, until it is shown not to stop Meta's calls to `/api/whatsapp/webhook`: a server cannot pass a browser challenge.
