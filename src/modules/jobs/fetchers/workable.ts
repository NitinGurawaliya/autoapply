import { z } from "zod";
import { asDate, plainText, type FetchedJob } from "../normalize";

/**
 * Workable (Phase M, M12): the public widget API, no sign-in, one request a company with every open job and its
 * description (`details=true`). `Company.slug` is the account in its addresses (apply.workable.com/<slug>). An unknown
 * account answers 404; an account with no openings an empty list. Indian employers on it: Apna, Zifo, Lokal.
 */

const API = "https://apply.workable.com/api/v1/widget/accounts";

const locationSchema = z.object({
  country: z.string().nullish(),
  countryCode: z.string().nullish(),
  city: z.string().nullish(),
  region: z.string().nullish(),
  hidden: z.boolean().nullish(),
});
const jobSchema = z.object({
  title: z.string(),
  shortcode: z.string(),
  url: z.string().nullish(),
  application_url: z.string().nullish(),
  published_on: z.string().nullish(),
  created_at: z.string().nullish(),
  telecommuting: z.boolean().nullish(),
  country: z.string().nullish(),
  city: z.string().nullish(),
  state: z.string().nullish(),
  locations: z.array(locationSchema).nullish(),
  description: z.string().nullish(),
});
const bodySchema = z.object({
  name: z.string().nullish(),
  jobs: z
    .array(z.unknown())
    .nullish()
    .transform((items) =>
      (items ?? []).flatMap((item) => {
        const parsed = jobSchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      }),
    ),
});

const place = (parts: Array<string | null | undefined>) => parts.map((part) => part?.trim()).filter(Boolean).join(", ");

/** The account in a Workable address (apply.workable.com/zifo/j/6A9E…, zifo.workable.com), or null. */
export function workableSlugOf(url: URL) {
  const host = url.hostname.toLowerCase();
  const sub = host.match(/^([a-z0-9-]+)\.workable\.com$/)?.[1];
  if (sub && !/^(apply|jobs|www|help|resources|careers-page|api)$/.test(sub)) return sub;
  if (host !== "apply.workable.com") return null;
  const first = url.pathname.split("/").filter(Boolean)[0]?.toLowerCase() ?? "";
  if (!/^[a-z0-9][a-z0-9-]{1,80}$/.test(first) || /^(j|api|careers|static|assets)$/.test(first)) return null;
  return first;
}

/**
 * Read gently (30 Nov, owner: "fix Workable"): four reads at once from GitHub's runner got 429 for half the accounts
 * (5,481 of 10,947), and each 429 counted as the company failing, so it was backed off. Now one request at a time per
 * process, WORKABLE_GAP_MS apart (default 1 s: ~320 reads an hour are due), and a 429 is "refused" (cadence.ts REFUSED:
 * no failure, no back-off). After a 429 nothing is sent until its Retry-After (else 60 s) has passed; the reads asked
 * for meanwhile are refused without a request, and the GitHub tick stops reading Workable for that run.
 */
const GAP_MS = Number(process.env.WORKABLE_GAP_MS) || 1000;
let lane: Promise<unknown> = Promise.resolve();
let nextAt = 0;
let coolUntil = 0;

function paced<T>(run: () => Promise<T>): Promise<T> {
  const turn = lane.then(async () => {
    const wait = nextAt - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    try {
      return await run();
    } finally {
      nextAt = Date.now() + GAP_MS;
    }
  });
  lane = turn.catch(() => undefined);
  return turn;
}

async function account(slug: string) {
  // Checked again at its turn: reads already waiting when a 429 came are not sent either.
  const response = await paced(async () =>
    Date.now() < coolUntil ? null : fetch(`${API}/${encodeURIComponent(slug)}?details=true`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(30000) }),
  );
  if (!response) throw new Error(`workable ${slug} refused (429, cooling down)`);
  if (response.status === 429) {
    const after = Number(response.headers.get("retry-after"));
    coolUntil = Date.now() + (Number.isFinite(after) && after > 0 ? Math.min(after, 600) : 60) * 1000;
    throw new Error(`workable ${slug} refused (429)`);
  }
  if (!response.ok) throw new Error(`workable ${slug} ${response.status}`);
  return bodySchema.parse(await response.json());
}

/** Every open job on the account, each with where it can be done (`offices`) for the India rule. */
export async function fetchWorkable(slug: string): Promise<FetchedJob[]> {
  const body = await account(slug);
  const jobs: FetchedJob[] = [];
  for (const job of body.jobs) {
    const postedAt = asDate(job.published_on ?? job.created_at);
    if (!postedAt) continue;
    const places = (job.locations ?? []).filter((item) => !item.hidden).map((item) => place([item.city, item.region, item.country]));
    const location = places[0] || place([job.city, job.state, job.country]);
    jobs.push({
      externalId: job.shortcode,
      title: job.title.trim(),
      location,
      description: plainText(job.description ?? ""),
      // The application form itself (apply.workable.com/j/<shortcode>/apply).
      applyUrl: job.application_url || `https://apply.workable.com/j/${job.shortcode}/apply`,
      postedAt,
      isRemote: job.telecommuting === true,
      offices: places.length > 1 ? places : undefined,
      raw: { shortcode: job.shortcode, location, places, published_on: job.published_on ?? null, telecommuting: job.telecommuting ?? null, url: job.url ?? null },
    });
  }
  return jobs;
}

/** The account's own name ("Zifo"), or null when the account does not exist. */
export async function workableName(slug: string) {
  const body = await account(slug).catch(() => null);
  return body?.name?.trim() || null;
}
