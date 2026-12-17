# Phase CF: the web app on Cloudflare

Owner, 17 Dec: Vercel paused the site and Pro is too expensive, so the web app moves to Cloudflare Workers.

<a id="cf1"></a>
### CF1 — The web app runs on Cloudflare's runtime

Do: `open-next.config.ts`, `wrangler.jsonc`, `src/lib/cloudflare.ts`, the per-request database and queue (`src/lib/db.ts`, `src/lib/queue.ts`), resumes without the native canvas, no `src/proxy.ts`.
Design: ARCHITECTURE 6.30.
Done when: the built app answers every kind of page in `opennextjs-cloudflare preview`, a resume upload is read and queued, and the upload holds no secret.

Done 17 Dec: 29 MB upload (limit 64), startup 0.8 s (limit 1 s), saved pages about 40 ms of computing, fresh ones 90-180 ms; upload, queue, sign-in redirects and cookie renewal checked with throwaway accounts.

<a id="cf2"></a>
### CF2 — Live on Cloudflare

Do: `docs/DEPLOY.md` 3b: the account, the KV, D1 and Hyperdrive pieces, the secrets, a first deploy on `workers.dev`, then the domain; then a deploy on every push to main.
Design: ARCHITECTURE 6.30.
Done when: `https://fuckjobboards.mom` is answered by Cloudflare, Google and WhatsApp sign-in work there, a right swipe reaches the worker, and a page dropped by `revalidatePath` is rebuilt.

Trial 17 Dec, free plan, `wingman.hopesalive-1947.workers.dev`: single visits mostly pass (saved job pages 4-18 ms of computing), but 2 of 20 signed-in requests and, at 2 visits a second, 24 of 120 public ones failed (error 503 or 500, 10 ms limit), and a feed page took 670 ms of computing. A second run the same day was worse: one visit every 3 s, 26 of 42 failed. Not usable on the free plan; the domain must not move to it.
