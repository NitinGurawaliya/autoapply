import { PgBoss } from "pg-boss";
import { onWorkers, perRequest } from "@/lib/cloudflare";
import { db, loadEnvFile, requestPool } from "@/lib/db";
import { SITES } from "@/modules/sources/sites";

loadEnvFile();

/**
 * One queue for every application (owner, 18 Nov). Every run is the stealthy Chrome (modules/apply/real-browser.ts), a
 * visible window: the worker fills the form and presses Submit itself, and a challenge the board still shows (an image
 * CAPTCHA, a bot check) hands that window to the person. So only a worker with a screen takes this queue (worker/index.ts);
 * the Docker worker reads jobs only. The earlier split by screen and Ashby protection level (apply-handoff,
 * apply-unprotected, apply-person, ASHBY_AUTO_SUBMIT) is gone.
 */
export const APPLY_QUEUE = "apply";
/** The queues before 18 Nov: a worker with a screen still empties them, and cancel and reap code still reads them. */
export const LEGACY_APPLY_QUEUES = ["apply-handoff", "apply-unprotected", "apply-person"];
/** Every queue an application can be on, for code that reads or cancels its queue jobs. */
/**
 * Applications on a site the user signs in to (Naukri, ARCHITECTURE 6.20): their own queue, taken only by a worker
 * running the signed-in-site code, so a worker on older code never picks one up and fails it.
 */
export const SITE_APPLY_QUEUE = "apply-site";
/** The sources whose applications go on SITE_APPLY_QUEUE (modules/sources/sites.ts SITES). */
const SIGNED_IN_SOURCES: readonly string[] = SITES;
/**
 * Applications on a signed-in site that applies only by its own requests, with no browser and no screen (Foundit,
 * apply/sites/founditDirect.ts; docs/foundit/TASKS.md F7). Their own queue, so a sources worker on older code (which
 * takes SITE_APPLY_QUEUE) never picks one up and fails it; taken by `--only=direct` and by a worker with Foundit on.
 */
export const DIRECT_APPLY_QUEUE = "apply-direct";
export const DIRECT_SOURCES: readonly string[] = ["foundit"];
export const APPLY_QUEUES = [APPLY_QUEUE, ...LEGACY_APPLY_QUEUES, SITE_APPLY_QUEUE, DIRECT_APPLY_QUEUE];
/**
 * Boards whose challenge goes to the person in the window (the adapters' `ctx.handoff`), and where an Ashby check, once
 * shown, keeps later runs of that application with the person (`withPerson`).
 * Keka (T96) and Zoho Recruit (M13, read by the worker since 21 Nov): image CAPTCHAs the worker reads in the form's window;
 * on Zoho one the reader cannot read goes to the person. Ashby, Lever, Workable, SmartRecruiters: the worker presses
 * Submit and a challenge goes to the person.
 */
export const HANDOFF_BOARDS: readonly string[] = ["ashby", "keka", "lever", "workable", "zohorecruit", "smartrecruiters"];
const INGEST_QUEUE = "ingest";
/**
 * Signing in to a user's own job-site account (Phase K, docs/naukri/TDD.md 4.2, 4.5): the site's login page in a visible
 * window, where the person signs in themselves. Only a worker with a screen takes it (worker/index.ts).
 */
export const SOURCE_CONNECT_QUEUE = "source-connect";
/** One user's run on a signed-in site (docs/naukri/TDD.md 4.6): their window, so only a worker with a screen takes it. */
export const INGEST_SOURCE_QUEUE = "ingest-source";
/** The schedule that hands each connected user a run (worker/schedule.ts SOURCE_INGEST_CRON); any worker takes it. */
export const SOURCE_INGEST_TICK = "source-ingest-tick";
/** The shared reader (K14): the plan tick keeps the search buckets and queues a window when some are due; a window reads them. */
export const READER_PLAN_QUEUE = "reader-plan";
export const READER_RUN_QUEUE = "reader-run";
const PRESCAN_QUEUE = "prescan";
const DISCOVER_QUEUE = "discover";
/** The daily per-board measurement (Phase M, M1; modules/jobs/boardDay.ts). */
export const BOARD_DAY_QUEUE = "board-day";
// Phase C (docs/companies/TDD.md 4.2): each night, the facts of the companies due (Wikidata, their own site).
export const COMPANY_PROFILE_QUEUE = "company-profile";
/** Tick mode (INGEST_MODE=tick, M2): every few minutes the tick sends each company due for a read its own job. */
export const INGEST_TICK_QUEUE = "ingest-tick";
export const INGEST_COMPANY_QUEUE = "ingest-company";
/** Phase Y, Y2: one job per inbound WhatsApp message (modules/whatsapp, worker/handlers/whatsapp-inbound.ts). */
export const WHATSAPP_INBOUND_QUEUE = "whatsapp-inbound";
/** Y17 (docs/whatsapp-onboarding/TDD.md 4.14.2): a person waits on this queue, so it is polled every 0.5 s (pg-boss's default is 2 s). */
export const WHATSAPP_INBOUND_POLL_SECONDS = 0.5;
/** Phase Y, Y3: the cron that plans the day and sends the morning digest (worker/handlers/whatsapp-nudge.ts). */
export const WHATSAPP_NUDGE_QUEUE = "whatsapp-nudge";
/** Phase B (docs/payments/TDD.md 4.7): the hourly reconcile that asks Dodo about subscriptions a webhook may have missed. */
export const BILLING_SYNC_QUEUE = "billing-sync";
/** Phase Y, Y4: a question or a result for a linked user (modules/whatsapp outbox.ts, worker/handlers/whatsapp-send.ts). */
export const WHATSAPP_SEND_QUEUE = "whatsapp-send";
/** Y13: a resume sent as a WhatsApp document, downloaded and read (modules/whatsapp/resume.ts, worker/handlers/whatsapp-resume.ts). */
export const WHATSAPP_RESUME_QUEUE = "whatsapp-resume";
/** Y15: one new user's feed, built while they answer the last onboarding steps; then `feed_ready` into their inbound group. */
export const WHATSAPP_WARM_QUEUE = "whatsapp-warm";
// D5a (docs/journey/TDD.md 4.2): a guest's count and top cards (capped verdicts), and the 24 h deletion every 30 minutes.
export const GUEST_WARM_QUEUE = "guest-warm";
export const GUEST_SWEEP_QUEUE = "guest-sweep";

async function ensureQueue(boss: PgBoss, name: string, options?: Parameters<PgBoss["createQueue"]>[1]) {
  const existing = await boss.getQueue(name);
  if (!existing) await boss.createQueue(name, options);
}

// One started queue per process, kept on globalThis (e2e verify, 18 Nov): as a module variable each route bundle
// (swipes, answers, retry, every after()) started its own pg-boss on first use, 2.5 s for start() plus 1.7 s for seven
// queue checks one after another, about 4.2 s per bundle, and each ran the queue's maintenance in the web process.
const global = globalThis as unknown as { wingmanBoss?: Promise<PgBoss> };

/**
 * The queue on Cloudflare (lib/cloudflare.ts): one per request, over the request's own connections. It only sends;
 * the worker makes the queues and runs the maintenance, so nothing is checked or created here.
 */
const requestBoss = perRequest(() => new PgBoss({ db: { executeSql: (text, values) => requestPool().query(text, values) }, migrate: false, supervise: false, schedule: false }).start());

/**
 * The queue. `role: "worker"` (src/worker) also runs pg-boss's maintenance and schedules; the web app only sends jobs,
 * so it starts without either. Queues are checked in parallel, once per process.
 */
export function getBoss(role: "web" | "worker" = "web") {
  if (onWorkers) return requestBoss();
  if (!global.wingmanBoss) {
    const connectionString = process.env.DIRECT_URL;
    if (!connectionString) throw new Error("DIRECT_URL is not set");
    // 30 s to connect, not pg-boss's 10: from India a busy minute took longer, and each was logged as a lost connection.
    const connection = { connectionString, connectionTimeoutMillis: 30_000 };
    const boss = new PgBoss(role === "worker" ? connection : { ...connection, supervise: false, schedule: false });
    // A lost connection (Wi-Fi drop, DNS failure, Neon waking up) is reported as an "error" event; with no listener Node
    // treats it as fatal and the whole worker exits (11/12 Oct: "getaddrinfo ENOTFOUND"). pg-boss keeps polling and
    // recovers by itself once the network is back, so the error is only logged.
    boss.on("error", (error: Error) => console.error(`queue: ${error.message.slice(0, 160)}`));
    const starting = boss.start().then(async (started) => {
      await Promise.all([
        ...[...APPLY_QUEUES, INGEST_QUEUE, PRESCAN_QUEUE, DISCOVER_QUEUE, BOARD_DAY_QUEUE, COMPANY_PROFILE_QUEUE, INGEST_TICK_QUEUE, SOURCE_CONNECT_QUEUE, INGEST_SOURCE_QUEUE, SOURCE_INGEST_TICK, READER_PLAN_QUEUE, READER_RUN_QUEUE, WHATSAPP_INBOUND_QUEUE, WHATSAPP_NUDGE_QUEUE, WHATSAPP_SEND_QUEUE, WHATSAPP_RESUME_QUEUE, WHATSAPP_WARM_QUEUE, GUEST_WARM_QUEUE, GUEST_SWEEP_QUEUE, BILLING_SYNC_QUEUE].map((name) => ensureQueue(started, name)),
        // One job per company at most, queued or running: a company still waiting is not sent again by the next tick.
        ensureQueue(started, INGEST_COMPANY_QUEUE, { policy: "exclusive" }),
      ]);
      return started;
    });
    // A start that fails (network down) is not cached, so the next call tries again.
    starting.catch(() => {
      if (global.wingmanBoss === starting) global.wingmanBoss = undefined;
    });
    global.wingmanBoss = starting;
  }
  return global.wingmanBoss;
}

/** The event that hands an application to a person (runner.ts), and the one that starts it afresh (lifecycle.ts retry). */
export const PERSON_HANDOFF = "Ashby asked to confirm a person is applying, so a person presses Submit";
const RETRIED_BY_YOU = "Retried by you";
/** How long an application waits for a worker with a screen before it fails (worker/reaper.ts). */
export const PERSON_WAIT_HOURS = 24;

/**
 * Whether the application is with a person: handed over (PERSON_HANDOFF) and not retried by the user since. Every later
 * run stays with a person (a retry after an error, the window opened again, an answer given, a run picked up again):
 * Ashby's check comes back on a rerun (24-25 Oct: 0 of 7 through).
 */
export function withPerson(events: Array<{ type: string; message: string; createdAt: Date }>) {
  const marks = events.filter((event) => (event.type === "ask_user" && event.message.startsWith(PERSON_HANDOFF)) || (event.type === "retry" && event.message.startsWith(RETRIED_BY_YOU)));
  const last = marks.reduce<(typeof marks)[number] | null>((latest, event) => (!latest || event.createdAt >= latest.createdAt ? event : latest), null);
  return last?.type === "ask_user";
}

/**
 * `person`: true sends it to a person, false starts it afresh (the user's Retry); left out, it stays where it is.
 * `job`: the application's job when the caller already read it (a swipe), so it is not read again.
 */
export async function enqueueApply(applicationId: string, delaySeconds = 0, options: { person?: boolean; job?: { source: string; applyUrl: string } } = {}) {
  const boss = await getBoss();
  const [row] = options.job
    ? [options.job]
    : await db.$queryRaw<Array<{ source: string; applyUrl: string }>>`
    SELECT j.source, j."applyUrl" FROM "Application" a JOIN "Job" j ON j.id = a."jobId" WHERE a.id = ${applicationId}`;
  const handoff = Boolean(row && HANDOFF_BOARDS.includes(row.source));
  const person =
    handoff &&
    (options.person ??
      withPerson(await db.applicationEvent.findMany({ where: { applicationId, OR: [{ type: "ask_user", message: { startsWith: PERSON_HANDOFF } }, { type: "retry", message: { startsWith: RETRIED_BY_YOU } }] }, select: { type: true, message: true, createdAt: true } })));
  // One hour covers a form plus waiting behind another application's security code, or a person pressing Submit (15
  // minutes); no automatic pg-boss retry, because the runner retries on its own and a blind re-run could apply twice.
  const data = person ? { applicationId, person: true } : { applicationId };
  const queue = row && DIRECT_SOURCES.includes(row.source) ? DIRECT_APPLY_QUEUE : row && SIGNED_IN_SOURCES.includes(row.source) ? SITE_APPLY_QUEUE : APPLY_QUEUE;
  return boss.send(queue, data, { expireInSeconds: 3600, retryLimit: 0, ...(delaySeconds > 0 ? { startAfter: delaySeconds } : {}) });
}

/**
 * One company's read in tick mode (M2). Grouped by board, so the worker caps how many reads of one board run at once
 * across every worker (`groupConcurrency`, INGEST_PER_HOST); one job per company (the queue's exclusive policy).
 */
export async function enqueueIngestCompany(companyId: string, board: string, runId: string) {
  const boss = await getBoss();
  return boss.send(INGEST_COMPANY_QUEUE, { companyId, runId }, { singletonKey: companyId, group: { id: board }, expireInSeconds: 15 * 60, retryLimit: 0 });
}

/**
 * The same for a whole tick's due companies, 500 to an insert: one `send` per company took ~0.35 s against Neon (899
 * in 5 min on 10 Nov), so 2,000 would outlast the tick. A company already waiting or running is skipped by the
 * queue's exclusive policy (the insert's ON CONFLICT DO NOTHING); returns how many were queued.
 */
export async function enqueueIngestCompanies(companies: Array<{ id: string; source: string; groupTier?: string }>, runId: string) {
  const boss = await getBoss();
  let sent = 0;
  for (let start = 0; start < companies.length; start += 500) {
    const jobs = companies.slice(start, start + 500).map((company) => ({
      data: { companyId: company.id, runId },
      singletonKey: company.id,
      // A gentle board's group tier ("gentle", modules/jobs/cadence.ts) is read one company at a time (worker/index.ts).
      group: company.groupTier ? { id: company.source, tier: company.groupTier } : { id: company.source },
      expireInSeconds: 15 * 60,
      retryLimit: 0,
    }));
    const ids = await boss.insert(INGEST_COMPANY_QUEUE, jobs, { returnId: true });
    sent += ids?.length ?? 0;
  }
  return sent;
}

/**
 * One inbound WhatsApp message (Y2). `group` is a key of the sender, not the number (modules/whatsapp phoneKey): the worker
 * takes one job per group at a time (groupConcurrency 1), so a user's messages are handled in order and none is dropped.
 * The job carries the sender and the text for the minutes it lives: it is deleted an hour after it completes (the only
 * place besides WhatsAppLink a number is held, ARCHITECTURE 6.25). Y13: the worker also puts internal events here (`resume_read`,
 * `resume_failed`, ids only), so their replies are serialised with the user's own messages.
 */
export async function enqueueWhatsAppInbound(data: object, group: string) {
  const boss = await getBoss();
  return boss.send(WHATSAPP_INBOUND_QUEUE, data, { group: { id: group }, expireInSeconds: 120, retryLimit: 2, retryDelay: 5, retentionSeconds: 3600, deleteAfterSeconds: 3600 });
}

/**
 * Y13 (docs/whatsapp-onboarding/TDD.md 4.2): one resume sent as a document. Ids only: the media id, the user and the
 * user's inbound group (a key, never the number). One per user at a time; 120 s, because Meta's media URL lasts about 5
 * minutes and the job fetches a fresh one from the media id on its one retry.
 */
export async function enqueueWhatsAppResume(data: { userId: string; mediaId: string; group: string; emailLater: boolean }) {
  const boss = await getBoss();
  return boss.send(WHATSAPP_RESUME_QUEUE, data, { singletonKey: data.userId, retryLimit: 1, retryDelay: 5, expireInSeconds: 120, deleteAfterSeconds: 3600 });
}

/** Y15: build one user's feed now (singleton per user: a second tap while it builds adds nothing). Ids only. */
export async function enqueueWhatsAppWarm(data: { userId: string; group: string }) {
  const boss = await getBoss();
  return boss.send(WHATSAPP_WARM_QUEUE, data, { singletonKey: data.userId, retryLimit: 1, retryDelay: 10, expireInSeconds: 600, deleteAfterSeconds: 3600 });
}

/**
 * A question or a result for a linked user (Y4, TDD 4.2). The job holds ids only, never a number or a text. Retry 3 with
 * backoff (10 s, 20 s, 40 s); the handler records a send that failed for good and never throws into the run that enqueued it.
 */
export async function enqueueWhatsAppSend(data: { userId: string; message: { type: "question" | "result"; applicationId: string } }) {
  const boss = await getBoss();
  return boss.send(WHATSAPP_SEND_QUEUE, data, { retryLimit: 3, retryDelay: 10, retryBackoff: true, expireInSeconds: 120, deleteAfterSeconds: 24 * 3600 });
}

export async function enqueueIngest(days: number) {
  const boss = await getBoss();
  // Two hours covers hundreds of companies; a run that overlaps another skips itself (modules/jobs/ingest.ts).
  return boss.send(INGEST_QUEUE, { days }, { expireInSeconds: 7200, retryLimit: 0 });
}

/**
 * Discovery on one board (modules/jobs/discovery.ts), its own job: the daily run gives each board one, so a slow board
 * (Greenhouse took 52 minutes on 2 Nov) cannot run the whole job past its time and leave the next boards out (Ashby
 * had not run since 1 Nov, Keka never). Four hours each; at most one per board queued or running.
 */
export async function enqueueDiscover(board: string) {
  const boss = await getBoss();
  return boss.send(DISCOVER_QUEUE, { board }, { singletonKey: `discover:${board}`, expireInSeconds: 4 * 3600, retryLimit: 0 });
}

/**
 * Pre-scan a user's feed for missing facts (modules/apply/prescan.ts); at most one per user and reason every 10
 * minutes. Building the feed also caches the model's verdicts on its jobs, so a scan queued when a resume is read
 * ("resume") or confirmed ("profile") makes the first feed a read instead of a wait (16 Oct QA: 10-15 s for a new user).
 */
/**
 * Open the site's sign-in for one user. At most one queued or running per user and site; 15 minutes covers the 10-minute
 * wait for the person; no retry (the user presses Connect again).
 */
export async function enqueueConnect(userId: string, site: string) {
  const boss = await getBoss();
  return boss.send(SOURCE_CONNECT_QUEUE, { userId, site }, { singletonKey: `connect:${site}:${userId}`, expireInSeconds: 900, retryLimit: 0 });
}

/** One run for one user and site; at most one queued or running each. 30 minutes covers a run's few pages. */
export async function enqueueSourceIngest(userId: string, site: string, by?: "tick") {
  const boss = await getBoss();
  return boss.send(INGEST_SOURCE_QUEUE, { userId, site, ...(by ? { by } : {}) }, { singletonKey: `ingest:${site}:${userId}`, expireInSeconds: 1800, retryLimit: 0 });
}

/** D5a: a guest's feed after the upload, or an account's after a claim moved a resume into it. Ids only, one per user. */
export async function enqueueGuestWarm(userId: string) {
  const boss = await getBoss();
  return boss.send(GUEST_WARM_QUEUE, { userId }, { singletonKey: userId, retryLimit: 1, retryDelay: 10, expireInSeconds: 300, deleteAfterSeconds: 3600 });
}

/** One window of the shared reader (K14): at most one per reader at a time. */
export async function enqueueReaderRun(site: string, reader: number) {
  const boss = await getBoss();
  return boss.send(READER_RUN_QUEUE, { site, reader }, { singletonKey: `reader:${site}:${reader}`, expireInSeconds: 3600, retryLimit: 0 });
}

export async function enqueuePrescan(userId: string, reason = "answers") {
  const boss = await getBoss();
  return boss.send(PRESCAN_QUEUE, { userId }, { singletonKey: `${userId}:${reason}`, singletonSeconds: 600, expireInSeconds: 1800, retryLimit: 0 });
}
