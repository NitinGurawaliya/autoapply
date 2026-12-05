import { explainOutcome } from "@/lib/explain";
import { plain, type CardJob } from "./cards";
import type { ConversationDeps } from "./conversation";
import { isTimeZone } from "./schedule";
import { appBase, type DeckFilter } from "./state";

/**
 * Phase Y, Y6 (docs/whatsapp/TDD.md 4.14 Facts): what the model may speak from, built fresh for every message it reads.
 * Today's set, the card on screen, the last 10 applications in the app's own words, today's and yesterday's counts, the
 * user's WhatsApp settings and the limits that apply today. The user is their first name only: never an email, a phone,
 * resume text or a saved answer. Jobs and applications are given short refs (J1, A1); the model proposes an action by ref,
 * and the code maps a ref back to an id, so an id the facts did not list cannot be acted on.
 */

/** One of the user's applications as the facts need it (the worker reads it from Postgres). */
export type ApplicationRow = {
  id: string;
  company: string;
  title: string;
  status: string;
  error: string | null;
  waitingFor: "code" | "answers" | null;
  updatedAt: Date;
};
export type DayCounts = { started: number; sent: number };

export type FactsDeps = {
  /** The user's first name (User.name's first word), or null. Nothing else about the user. */
  firstName(userId: string): Promise<string | null>;
  /** Y9: a job dropped to the user as it came in (not in today's set), when it is still in their ranked list and unswiped. */
  freshJob?(userId: string, jobId: string): Promise<CardJob | null>;
  /** The user's latest applications, newest first. */
  applications(userId: string, limit: number): Promise<ApplicationRow[]>;
  /** Applications started and sent today and yesterday, in the user's zone. */
  counts(userId: string, now: Date, timezone: string): Promise<{ today: DayCounts; yesterday: DayCounts; needYou: number }>;
  /** The limits that apply today: the applications the daily cap still allows, and those in flight against their cap. */
  limits(userId: string): Promise<{ appliesLeftToday: number; inFlight: number; maxInFlight: number }>;
};

/** The messages the user gets here on their own (outbox.ts, nudge.ts). */
export const UPDATES =
  "I message the user here, without being asked: each time an application is sent, when one needs an answer from them (the question comes here), when one does not go through (with the reason), new jobs that fit as they are posted (08:00 to 23:00), and a summary each morning.";

export type JobFact = { ref: string; company: string; role: string; place: string; remote: boolean; experience: string; fit: string; why: string; swiped: boolean };
export type ApplicationFact = { ref: string; company: string; role: string; status: string; next: string | null; waitsFor: string | null; updated: string };

export type Facts = {
  user: { firstName: string | null };
  now: string;
  appLink: string;
  today: { jobsInSet: number; released: number; openNow: number; moreToRelease: boolean; filter: DeckFilter | null; jobs: JobFact[] };
  onScreen: string | null;
  applications: ApplicationFact[];
  counts: { today: DayCounts; yesterday: DayCounts; needYou: number };
  settings: { morningAt: string; timezone: string; dropsPerDay: number; maxDropsPerDay: number; pausedUntil: string | null };
  limits: { appliesLeftToday: number; inFlight: number; maxInFlight: number };
  /** What this chat already tells the user without being asked (5 Dec: "tell me when a job is sent" got a vague answer). */
  updates: string;
};

export type BuiltFacts = {
  facts: Facts;
  /** ref → job (with whether it was swiped), and the reverse. */
  jobs: Map<string, CardJob & { swiped: boolean }>;
  refOf: Map<string, string>;
  /** ref → application id. */
  applications: Map<string, ApplicationRow>;
};

export type FactsInput = {
  userId: string;
  now: Date;
  morningAt: string;
  timezone: string;
  dropsPerDay: number;
  maxDropsPerDay: number;
  pausedUntil: Date | null;
  /** The deck of this session (ids in order) and the card on screen, when a deck is open. */
  deck: { jobIds: string[]; at: number } | null;
  filter: DeckFilter | null;
};

const TIER = { strong: "Strong fit", good: "Good fit", stretch: "Stretch" } as const;
const MAX_JOBS = 12;
const MAX_APPLICATIONS = 10;

/** "just now", "3 hours ago", "2 days ago". */
export function ago(at: Date, now: Date) {
  const minutes = Math.max(0, Math.round((now.getTime() - at.getTime()) / 60_000));
  if (minutes < 2) return "just now";
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

const zone = (timezone: string) => (isTimeZone(timezone) ? timezone : "Asia/Kolkata");
const dayWords = (at: Date, timezone: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: zone(timezone) }).format(at);
const timeWords = (at: Date, timezone: string) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: zone(timezone) }).format(at);

function jobFact(ref: string, job: CardJob, swiped: boolean): JobFact {
  const years = job.requiredYears && job.requiredYears > 0 ? `${Math.round(job.requiredYears)}+ years` : "not stated";
  return {
    ref,
    company: plain(job.company, 60),
    role: plain(job.title, 90),
    place: plain(job.location, 60) || (job.remoteType === "remote" ? "Remote" : "not stated"),
    remote: job.remoteType === "remote",
    experience: years,
    fit: job.tier ? TIER[job.tier] : "not rated",
    why: plain(job.reason, 240),
    swiped,
  };
}

/** The facts for one message. Every loader is the app's own; nothing here touches the database directly. */
export async function buildFacts(input: FactsInput, conversation: Pick<ConversationDeps, "loadView" | "describeJob">, deps: FactsDeps): Promise<BuiltFacts> {
  const { userId, now, timezone } = input;
  const [view, firstName, rows, counts, limits] = await Promise.all([
    conversation.loadView(userId),
    deps.firstName(userId),
    deps.applications(userId, MAX_APPLICATIONS),
    deps.counts(userId, now, timezone),
    deps.limits(userId),
  ]);

  const jobs = new Map<string, CardJob & { swiped: boolean }>();
  const refOf = new Map<string, string>();
  const add = (job: CardJob, swiped: boolean) => {
    if (refOf.has(job.id) || jobs.size >= MAX_JOBS) return;
    const ref = `J${jobs.size + 1}`;
    jobs.set(ref, { ...job, swiped });
    refOf.set(job.id, ref);
  };
  const open = view?.jobs ?? [];
  // The card on screen first (it is the one "this" means), then the deck's order, then the rest of what is open.
  const onScreenId = input.deck ? input.deck.jobIds[input.deck.at] ?? null : null;
  // A drop (Y9) puts a new job on screen that today's set does not hold: "apply to this" still means it.
  const onScreenJob = onScreenId ? (open.find((job) => job.id === onScreenId) ?? (await deps.freshJob?.(userId, onScreenId)) ?? undefined) : undefined;
  if (onScreenJob) add(onScreenJob, false);
  for (const id of input.deck?.jobIds ?? []) {
    const job = open.find((candidate) => candidate.id === id);
    if (job) add(job, false);
  }
  for (const job of open) add(job, false);
  // Jobs of this session's deck that are no longer open were swiped (here or in the app).
  for (const id of input.deck?.jobIds ?? []) {
    if (refOf.has(id) || jobs.size >= MAX_JOBS) continue;
    const described = await conversation.describeJob(id);
    if (described) add({ id, title: described.title, company: described.company, location: "", requiredYears: null, tier: null, reason: "" }, true);
  }

  const applications = new Map<string, ApplicationRow>();
  const applicationFacts: ApplicationFact[] = rows.slice(0, MAX_APPLICATIONS).map((row, index) => {
    const ref = `A${index + 1}`;
    applications.set(ref, row);
    const words = explainOutcome(row.status, row.error, row.waitingFor);
    return {
      ref,
      company: plain(row.company, 60),
      role: plain(row.title, 90),
      status: words.headline,
      next: words.next,
      waitsFor: row.status === "needs_input" ? (row.waitingFor === "code" ? "the security code the job board emailed" : "an answer from the user") : null,
      updated: ago(row.updatedAt, now),
    };
  });

  const paused = input.pausedUntil && input.pausedUntil.getTime() > now.getTime() ? input.pausedUntil : null;
  const facts: Facts = {
    user: { firstName: firstName ? plain(firstName, 30) : null },
    now: `${dayWords(now, timezone)}, ${timeWords(now, timezone)}`,
    appLink: `${appBase()}/feed`,
    today: {
      jobsInSet: view?.total ?? 0,
      released: view?.released ?? 0,
      openNow: open.length,
      moreToRelease: view?.more ?? false,
      filter: input.filter,
      jobs: [...jobs.entries()].map(([ref, job]) => jobFact(ref, job, job.swiped)),
    },
    onScreen: onScreenJob ? (refOf.get(onScreenJob.id) ?? null) : null,
    applications: applicationFacts,
    counts,
    settings: {
      morningAt: input.morningAt,
      timezone: zone(timezone),
      dropsPerDay: input.dropsPerDay,
      maxDropsPerDay: input.maxDropsPerDay,
      pausedUntil: paused ? dayWords(paused, timezone) : null,
    },
    limits,
    updates: UPDATES,
  };
  return { facts, jobs, refOf, applications };
}
