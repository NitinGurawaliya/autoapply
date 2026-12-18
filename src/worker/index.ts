import { hostname } from "node:os";
import { db } from "@/lib/db";
import { APPLY_QUEUE, BILLING_SYNC_QUEUE, DIRECT_APPLY_QUEUE, getBoss, GUEST_SWEEP_QUEUE, GUEST_WARM_QUEUE, INGEST_SOURCE_QUEUE, LEGACY_APPLY_QUEUES, READER_PLAN_QUEUE, READER_RUN_QUEUE, SITE_APPLY_QUEUE, SOURCE_CONNECT_QUEUE, SOURCE_INGEST_TICK, WHATSAPP_INBOUND_POLL_SECONDS, WHATSAPP_INBOUND_QUEUE, WHATSAPP_NUDGE_QUEUE, WHATSAPP_RESUME_QUEUE, WHATSAPP_SEND_QUEUE, WHATSAPP_WARM_QUEUE } from "@/lib/queue";
import { billingConfigured, reconcileStale } from "@/modules/billing";
import { guardUndiciParserAssertions } from "@/lib/undici-guard";
import { sealKeyReady } from "@/lib/sealed";
import { sitesOn } from "@/lib/site-flags";
import { proxyTemplate } from "@/modules/sources/egress";
import { isSite } from "@/modules/sources/sites";
import { canShowWindow } from "@/modules/apply/browser";
import { relayConfig, startRelay } from "@/modules/apply/sites/relay";
import { sharedReaderOn } from "@/modules/sources";
import { whatsappEnabled } from "@/modules/whatsapp";
import { handleApply } from "./handlers/apply";
import { handleBoardDay } from "./handlers/board-day";
import { handleCompanyProfile } from "./handlers/company-profile";
import { handleDiscover } from "./handlers/discover";
import { handleIngest } from "./handlers/ingest";
import { handleIngestCompany } from "./handlers/ingest-company";
import { handleIngestTick } from "./handlers/ingest-tick";
import { handlePrescan } from "./handlers/prescan";
import { handleSourceConnect } from "./handlers/sourceConnect";
import { handleSourceIngest, handleSourceIngestTick } from "./handlers/sourceIngest";
import { handleReaderPlan, handleReaderRun } from "./handlers/reader";
import { handleWhatsAppInbound } from "./handlers/whatsapp-inbound";
import { handleWhatsAppResume } from "./handlers/whatsapp-resume";
import { handleWhatsAppWarm } from "./handlers/whatsapp-warm";
import { handleGuestSweep, handleGuestWarm } from "./handlers/guest";
import { handleWhatsAppNudge } from "./handlers/whatsapp-nudge";
import { handleWhatsAppSend } from "./handlers/whatsapp-send";
import { expirePersonHandoffs, housekeeping, reapStaleRuns } from "./reaper";
import { registerSchedules } from "./schedule";
import { claimWorkerLock } from "./single";

// `--only=sources` (or WORKER_ONLY=sources): a worker for the user's own job-site accounts only (Naukri sign-in and job
// runs, docs/naukri/TDD.md 4.2), beside a normal worker or with none: it takes no applications, schedules or reaping,
// so trying Naukri on a laptop never picks up real applications from the shared queues.
const ONLY_SOURCES = process.argv.includes("--only=sources") || process.env.WORKER_ONLY === "sources";
// `--only=direct` (or WORKER_ONLY=direct): applications on a site applied to by its own requests only (Foundit,
// lib/queue.ts DIRECT_APPLY_QUEUE), one at a time. No browser and no screen, so no worker lock (the lock guards the browser
// folders) and nothing else: no sign-ins, reads, other applications, schedules or reaping.
const ONLY_DIRECT = process.argv.includes("--only=direct") || process.env.WORKER_ONLY === "direct";

async function directOnly() {
  if (!sitesOn("apply").includes("foundit")) throw new Error("--only=direct needs ENABLE_FOUNDIT=1 and ENABLE_FOUNDIT_APPLY=1");
  const boss = await getBoss();
  await boss.work(DIRECT_APPLY_QUEUE, { localConcurrency: 1 }, handleApply);
  console.log(`worker (direct only) listening for ${DIRECT_APPLY_QUEUE}; no browser, no other queues, schedules or reaping`);
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log(`worker: ${signal}: finishing the run in progress (signal again to stop now)`);
    void boss.stop({ graceful: true, timeout: 2 * 60 * 1000 }).finally(() => process.exit(0));
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
}

/**
 * Streamed sign-ins (K8): with SOURCE_STREAM_PORT, SOURCE_STREAM_PUBLIC_URL and SOURCE_STREAM_SECRET set, this worker
 * serves the user's sign-in window to their phone (modules/apply/sites/relay.ts); without them it shows K1's window on
 * its own screen. A configured relay that cannot start is logged and the worker carries on with the window.
 */
async function startSignInRelay() {
  const config = relayConfig();
  if ("error" in config) {
    if (process.env.SOURCE_STREAM_PORT || process.env.SOURCE_STREAM_PUBLIC_URL) console.error(`relay: off (${config.error})`);
    return;
  }
  await startRelay().catch((error) => console.error(`relay: could not start (${error instanceof Error ? error.message.slice(0, 120) : "failed"})`));
}

/**
 * The shared reader (K14, NAUKRI_READER=1): works the plan tick and the reader windows, and keeps the tick scheduled every
 * 20 minutes (pg-boss keeps the schedule in the database, so one worker setting it is enough and a second is harmless).
 */
async function startReader(boss: Awaited<ReturnType<typeof getBoss>>) {
  if (!sharedReaderOn()) return;
  // Every reader site needs a proxy here: the reader never reads from a worker's own address, and the queue is shared, so a
  // worker without one would take every site's windows only to fail them (18-19 Dec: the laptop apply worker, which loads
  // the website's settings through the shared Prisma client, failed 7 Naukri windows and LinkedIn's first with "No proxy").
  const noProxy = sitesOn("reader").filter((site) => isSite(site) && !proxyTemplate(site));
  if (noProxy.length > 0) {
    console.log(`reader: off on this worker, no proxy for ${noProxy.join(", ")}`);
    return;
  }
  await boss.work(READER_PLAN_QUEUE, handleReaderPlan);
  await boss.work(READER_RUN_QUEUE, { localConcurrency: 1 }, handleReaderRun);
  await boss.schedule(READER_PLAN_QUEUE, "*/20 * * * *", {}, { tz: "UTC", missed: "once", expireInSeconds: 600, retryLimit: 0 });
  console.log(`reader: the shared reader is on (plan every 20 minutes)`);
}

async function sourcesOnly() {
  claimWorkerLock();
  if (!canShowWindow()) throw new Error("--only=sources needs a screen: the sign-in and the job runs open a visible Chrome window");
  const boss = await getBoss();
  await startSignInRelay();
  await boss.work(SOURCE_CONNECT_QUEUE, { localConcurrency: 2 }, handleSourceConnect);
  await boss.work(INGEST_SOURCE_QUEUE, { localConcurrency: 1 }, handleSourceIngest);
  // Applications on the user's own signed-in site (Naukri), one at a time: never the shared apply queue.
  await boss.work(SITE_APPLY_QUEUE, { localConcurrency: 1 }, handleApply);
  // Foundit's, sent as its own requests (lib/queue.ts DIRECT_APPLY_QUEUE): the same container takes them when Foundit is on.
  if (sitesOn("apply").includes("foundit")) await boss.work(DIRECT_APPLY_QUEUE, { localConcurrency: 1 }, handleApply);
  await startReader(boss);
  console.log(`worker (sources only) listening for ${SOURCE_CONNECT_QUEUE}, ${INGEST_SOURCE_QUEUE}, ${SITE_APPLY_QUEUE}${sitesOn("apply").includes("foundit") ? ` and ${DIRECT_APPLY_QUEUE}` : ""}; no other applications, schedules or reaping`);
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log(`worker: ${signal}: finishing the run in progress (signal again to stop now)`);
    void boss.stop({ graceful: true, timeout: 12 * 60 * 1000 }).finally(() => process.exit(0));
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
  // The web app offers Connect only while a worker with a screen beats (modules/sources screenWorkerAlive).
  const host = `${process.env.WORKER_NAME?.trim() || hostname()}:sources`;
  const startedAt = new Date();
  const beat = async () => {
    await db.workerBeat.upsert({ where: { id: host }, create: { id: host, beatAt: new Date(), startedAt, hasScreen: true }, update: { beatAt: new Date(), startedAt, hasScreen: true } }).catch(() => undefined);
  };
  void beat();
  setInterval(() => void beat(), 60_000);
}

async function main() {
  if (ONLY_DIRECT) return directOnly();
  if (ONLY_SOURCES) return sourcesOnly();
  claimWorkerLock();
  guardUndiciParserAssertions();
  const boss = await getBoss("worker");
  // Runs share one Chromium, each in its own context (modules/apply/browser.ts), so concurrency is bounded by RAM
  // (a context is a fraction of a browser) and by how many simultaneous submissions from one IP the ATS tolerates.
  // A run waiting on a security code holds one slot for up to 10 minutes.
  const concurrency = Math.min(Math.max(Number(process.env.APPLY_CONCURRENCY) || 3, 1), 24);
  // Every application runs in the stealthy Chrome, a visible window (lib/queue.ts APPLY_QUEUE), so only a worker with a
  // screen applies; one without (the Docker worker) reads jobs only. The pre-18 Nov queues are emptied here too.
  const applies = canShowWindow();
  if (applies) for (const queue of [APPLY_QUEUE, ...LEGACY_APPLY_QUEUES]) await boss.work(queue, { localConcurrency: concurrency }, handleApply);
  // Applications on a user's own signed-in site (Naukri; lib/queue.ts SITE_APPLY_QUEUE): one at a time per worker, in the user's
  // own window. Only a worker that has a site's apply switched on (ENABLE_<SITE>_APPLY) takes them: one without it would pick
  // an application up only to block it as "switched off" (28 Nov: a laptop apply worker did, for a swiped Naukri job).
  // Signed-in sites need the key that seals and opens a user's session (BROWSER_STATE_KEY): a worker without it never takes
  // their sign-ins, runs or applies (2 Dec: the laptop apply worker, keyless, took a phone sign-in beside the Naukri
  // container and failed it with "sign-in isn't available right now").
  // And a proxy (SIGNED_IN_PROXY_URL): their traffic never leaves from a worker's own address, so a worker without one would
  // take every Naukri and Hirist apply only to fail it (18 Dec: the laptop apply worker, started with the website's
  // settings, key and switches but no proxy, failed five of Nitin's swipes with "No proxy is set for signed-in sites").
  const signedIn = applies && sealKeyReady() && Boolean(process.env.SIGNED_IN_PROXY_URL?.trim());
  if (signedIn && sitesOn("apply").length > 0) await boss.work(SITE_APPLY_QUEUE, { localConcurrency: 1 }, handleApply);
  if (signedIn && sitesOn("apply").includes("foundit")) await boss.work(DIRECT_APPLY_QUEUE, { localConcurrency: 1 }, handleApply);
  // Signing in to a user's own job-site account (Naukri): a window the person sees, so a screen is needed (docs/naukri/TDD.md 4.2).
  if (signedIn) await startSignInRelay();
  if (signedIn) await boss.work(SOURCE_CONNECT_QUEUE, { localConcurrency: 2 }, handleSourceConnect);
  // A user's run on their signed-in site, in their window: one at a time per worker (docs/naukri/TDD.md 4.2).
  if (signedIn) await boss.work(INGEST_SOURCE_QUEUE, { localConcurrency: 1 }, handleSourceIngest);
  if (applies) await startReader(boss);
  await boss.work(SOURCE_INGEST_TICK, handleSourceIngestTick);
  await boss.work("ingest", handleIngest);
  await boss.work("prescan", handlePrescan);
  // The daily run hands each board its own job; this takes them one at a time (handlers/discover.ts).
  await boss.work("discover", handleDiscover);
  await boss.work("board-day", handleBoardDay);
  await boss.work("company-profile", handleCompanyProfile);
  // Tick mode (M2): reads of different boards run side by side; at most INGEST_PER_HOST of one board at once, across
  // every worker (pg-boss group concurrency, the group being the board).
  await boss.work("ingest-tick", handleIngestTick);
  const ingestConcurrency = Math.min(Math.max(Number(process.env.INGEST_CONCURRENCY) || 8, 1), 32);
  const perHost = Math.min(Math.max(Number(process.env.INGEST_PER_HOST) || 4, 1), ingestConcurrency);
  // A gentle board (Workday, modules/jobs/cadence.ts) one company at a time (owner, 18 Nov: its bot check).
  await boss.work("ingest-company", { localConcurrency: ingestConcurrency, groupConcurrency: { default: perHost, tiers: { gentle: 1 } } }, handleIngestCompany);
  console.log(applies ? `worker listening for apply (x${concurrency}), ${signedIn ? `${SOURCE_CONNECT_QUEUE}, ${INGEST_SOURCE_QUEUE} and ` : "no signed-in sites (no BROWSER_STATE_KEY), "}ingest` : "worker listening for ingest only (no screen, so no applications)");
  // Phase Y, Y2: WhatsApp messages need no screen, so the Docker worker takes them too. One job per sender at a time (the
  // group), so a user's messages are handled in order. Off unless WHATSAPP_ENABLED=1.
  if (whatsappEnabled()) await boss.work(WHATSAPP_INBOUND_QUEUE, { localConcurrency: 4, groupConcurrency: 1, pollingIntervalSeconds: WHATSAPP_INBOUND_POLL_SECONDS }, handleWhatsAppInbound);
  // Y3: the nudge (plan the day, send the morning digest) is a cron every 5 minutes; any worker may take it, so the Docker one does too.
  if (whatsappEnabled()) await boss.work(WHATSAPP_NUDGE_QUEUE, handleWhatsAppNudge);
  // Y4: questions and results for linked users (the runner's pauses and ends queue them); no screen needed either.
  if (whatsappEnabled()) await boss.work(WHATSAPP_SEND_QUEUE, { localConcurrency: 2, includeMetadata: true }, handleWhatsAppSend);
  // Y13: a resume sent as a WhatsApp document (download, read, then an event into the user's inbound group).
  if (whatsappEnabled()) await boss.work(WHATSAPP_RESUME_QUEUE, { localConcurrency: 2 }, handleWhatsAppResume);
  if (whatsappEnabled()) await boss.work(WHATSAPP_WARM_QUEUE, { localConcurrency: 2 }, handleWhatsAppWarm);
  // D5a (docs/journey/TDD.md 4.2): a guest's feed and the 24 h deletion; no screen needed, so every worker takes them.
  await boss.work(GUEST_WARM_QUEUE, { localConcurrency: 2 }, handleGuestWarm);
  await boss.work(GUEST_SWEEP_QUEUE, handleGuestSweep);

  // Phase B (docs/payments/TDD.md 4.7): the billing reconcile needs no screen; any worker with Dodo's key takes it.
  if (billingConfigured()) await boss.work(BILLING_SYNC_QUEUE, async () => console.log(`billing-sync: ${JSON.stringify(await reconcileStale())}`));

  // Graceful stop (Ctrl+C, `docker stop -t 960`): take no new jobs and let the runs in progress finish, up to a handoff's
  // 15-minute wait, so a restart never cuts off a run after its Submit (21 Oct: a restart seconds after Rubrik's Submit
  // left it "check your email"). A second signal stops at once; the reaper then handles what was cut off.
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log(`worker: ${signal}: finishing the runs in progress, taking no new ones (signal again to stop now)`);
    void boss.stop({ graceful: true, timeout: 16 * 60 * 1000 }).finally(() => process.exit(0));
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
  const ingest = await registerSchedules(boss);
  console.log(`ingest scheduled (${ingest.mode}): "${ingest.cron}" ${ingest.timezone}, last ${ingest.days} days; discovery "${ingest.discoverCron}"; board day "${ingest.boardDayCron}"; signed-in sites "${ingest.sourceCron}"`);

  // Heartbeat for /api/health: a worker that has not beaten for a few minutes is down.
  const host = process.env.WORKER_NAME?.trim() || hostname();
  const startedAt = new Date();
  const beat = async () => {
    await db.workerBeat.upsert({ where: { id: host }, create: { id: host, beatAt: new Date(), startedAt, hasScreen: canShowWindow() }, update: { beatAt: new Date(), startedAt, hasScreen: canShowWindow() } }).catch(() => undefined);
    // The single worker (2 Dec, scripts/worker-container.ps1) also serves signed-in sites: it beats as their worker too,
    // so /api/health's naukriWorker sees it as a `--only=sources` worker is seen.
    if (signedIn) await db.workerBeat.upsert({ where: { id: `${host}:sources` }, create: { id: `${host}:sources`, beatAt: new Date(), startedAt, hasScreen: true }, update: { beatAt: new Date(), startedAt, hasScreen: true } }).catch(() => undefined);
  };
  void beat();
  setInterval(() => void beat(), 60_000);

  // Runs whose worker died stay "active" forever otherwise. Every worker checks; the reaper is idempotent.
  const reap = async () => {
    try {
      const count = await reapStaleRuns();
      if (count > 0) console.log(`reaped ${count} stale application(s)`);
      const expired = await expirePersonHandoffs();
      if (expired > 0) console.log(`${expired} person handoff(s) waited too long for a screen`);
    } catch (error) {
      console.error("reaper failed:", error instanceof Error ? error.message : error);
    }
  };
  void reap();
  setInterval(() => void reap(), 60_000);

  const tidy = async () => {
    try {
      const removed = await housekeeping();
      if (removed > 0) console.log(`removed ${removed} browser profile folder(s) of deleted accounts`);
    } catch (error) {
      console.error("housekeeping failed:", error instanceof Error ? error.message : error);
    }
  };
  void tidy();
  setInterval(() => void tidy(), 10 * 60_000);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "worker failed");
  process.exit(1);
});
