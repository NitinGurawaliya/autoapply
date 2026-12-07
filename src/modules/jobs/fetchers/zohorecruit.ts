import { z } from "zod";
import { asDate, plainText, type FetchedJob } from "../normalize";

/**
 * Zoho Recruit career portals (T99): `{company}.zohorecruit.in` (or .com, .eu) `/jobs/Careers`. Zoho has no public
 * JSON feed for a portal (its page makes no request for jobs): the public page carries every published opening as
 * JSON in a hidden `<input id="jobs">`, which is what is read here. A company's slug is the portal host
 * ("artingdigital.zohorecruit.in"); a portal not named "Careers" is written "host/Portal". An unknown host answers 200
 * "Page does not exist", with no jobs input: null, not a board.
 */

const HOST = /^[a-z0-9-]+\.zohorecruit\.(in|com|eu|com\.au|jp)$/;

export function parseZohoSlug(slug: string) {
  const [host, portal = "Careers"] = slug.split("/");
  if (!HOST.test(host) || !/^[A-Za-z0-9_-]+$/.test(portal)) return null;
  return { host, portal, url: `https://${host}/jobs/${portal}` };
}

/** The slug of a portal address ("https://artingdigital.zohorecruit.in/jobs/Careers/1074…/French-…"). */
export function zohoSlugOf(url: URL) {
  const host = url.hostname.toLowerCase();
  if (!HOST.test(host) || /^(www|help|alumni)\./.test(host)) return null;
  const portal = url.pathname.match(/^\/jobs\/([A-Za-z0-9_-]+)/)?.[1];
  return portal && portal !== "Careers" ? `${host}/${portal}` : host;
}

// Which fields a portal shows is the company's setting: a portal may leave out the date or the description.
const jobSchema = z.object({
  id: z.string(),
  Posting_Title: z.string().optional(),
  Job_Opening_Name: z.string().optional(),
  City: z.string().nullish(),
  State: z.string().nullish(),
  Country: z.string().nullish(),
  Remote_Job: z.boolean().nullish(),
  Job_Description: z.string().nullish(),
  Work_Experience: z.string().nullish(),
  Job_Type: z.string().nullish(),
  Date_Opened: z.string().nullish(),
  Publish: z.boolean().nullish(),
});

const unescape = (text: string) =>
  text
    .replace(/&#34;|&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** The portal page's openings and its title, or null when the host has no portal. */
export async function readZohoPortal(slug: string) {
  const portal = parseZohoSlug(slug);
  if (!portal) return null;
  const response = await fetch(portal.url, { headers: { Accept: "text/html" }, signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`zohorecruit ${slug} ${response.status}`);
  const html = await response.text();
  const input = html.match(/<input\b[^>]*\bvalue="([^"]*)"[^>]*\bid="jobs"/) ?? html.match(/<input\b[^>]*\bid="jobs"[^>]*\bvalue="([^"]*)"/);
  if (!input) return null;
  const items = z.array(z.unknown()).parse(JSON.parse(unescape(input[1])));
  return { portal, items, title: unescape(html.match(/<title>([^<]{1,160})<\/title>/i)?.[1] ?? "").trim() };
}

/** A JavaScript string literal's body, unescaped (\xHH, \uHHHH, \n, \/ and the like). */
const jsString = (raw: string) =>
  raw.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|.)/g, (_, esc: string) =>
    esc.length > 1 ? String.fromCharCode(parseInt(esc.slice(1), 16)) : ({ n: "\n", r: "\r", t: "\t" } as Record<string, string>)[esc] ?? esc,
  );

// Job pages read per portal read: the rest wait for the next read (a page is ~1.7 MB).
const DETAIL_MAX = 40;
const UNSURE_MAX = 10;
const DETAIL_PAUSE_MS = 300;

/**
 * One opening's own page (`/jobs/<portal>/<id>`), which carries it as `var jobs = JSON.parse('[…]')` with its description,
 * experience and opening date even where the portal's list hides them. Null when the page fails.
 */
async function readZohoJob(portalUrl: string, id: string) {
  const response = await fetch(`${portalUrl}/${id}`, { headers: { Accept: "text/html" }, signal: AbortSignal.timeout(30000) }).catch(() => null);
  if (!response?.ok) return null;
  const html = await response.text();
  const literal = html.match(/var jobs = JSON\.parse\('((?:[^'\\]|\\.)*)'\)/)?.[1];
  if (!literal) return null;
  try {
    const items = z.array(jobSchema).parse(JSON.parse(jsString(literal)));
    return items.find((item) => item.id === id) ?? null;
  } catch {
    return null;
  }
}

/**
 * Every published opening on the portal; one without an opening date is dated when first seen (8 Dec; before, dropped).
 * `known` (ingest only): openings stored with a description. 8 Dec: where the list hides an opening's description, a
 * known one is kept from the list alone (its stored text stays) and a new one is read from its own page, at most
 * DETAIL_MAX a read; before, those openings were stored with no text and never reached a feed.
 */
export async function fetchZohoRecruit(slug: string, options: { known?: ReadonlySet<string> } = {}): Promise<FetchedJob[]> {
  const page = await readZohoPortal(slug);
  if (!page) throw new Error(`zohorecruit ${slug}: no portal`);
  const jobs: FetchedJob[] = [];
  const listed = page.items.flatMap((item) => {
    const parsed = jobSchema.safeParse(item);
    return parsed.success && parsed.data.Publish !== false ? [parsed.data] : [];
  });
  // India openings' pages are read first. One with no country (a remote one, mostly) may not be stored and so is read
  // again each time: at most UNSURE_MAX of those a read.
  const indian = (job: { Country?: string | null }) => /india/i.test(job.Country ?? "");
  listed.sort((a, b) => Number(indian(b)) - Number(indian(a)));
  let detailsLeft = DETAIL_MAX;
  let unsureLeft = UNSURE_MAX;
  for (let job of listed) {
    const externalId = `${page.portal.host}:${job.id}`;
    let listOnly = false;
    let detailRead = false;
    // An opening in another country (and not remote), or listed as opened past ingest's 60 days, is not stored: its
    // page is not read.
    const abroad = !!job.Country?.trim() && !indian(job) && job.Remote_Job !== true;
    const old = (asDate(job.Date_Opened)?.getTime() ?? Date.now()) < Date.now() - 60 * 86_400_000;
    const hidden = plainText(job.Job_Description ?? "").length < 50 || !asDate(job.Date_Opened);
    if (options.known && !abroad && !old && hidden) {
      if (options.known.has(externalId)) listOnly = true;
      else if (detailsLeft > 0 && (indian(job) || unsureLeft > 0)) {
        detailsLeft--;
        if (!indian(job)) unsureLeft--;
        const full = await readZohoJob(page.portal.url, job.id);
        // The page's own date too (8 Dec, owner): Xiarch's "Frontend Developer" showed "Posted today" while its page said
        // 17 Dec 2025. An opening past ingest's cutoff then leaves the pool (ingest rewrites a stored one with its date).
        if (full) {
          detailRead = true;
          job = { ...job, Job_Description: full.Job_Description ?? job.Job_Description, Work_Experience: full.Work_Experience ?? job.Work_Experience, Date_Opened: full.Date_Opened ?? job.Date_Opened };
        }
        await new Promise((resolve) => setTimeout(resolve, DETAIL_PAUSE_MS));
      }
    }
    const title = (job.Posting_Title || job.Job_Opening_Name || "").trim();
    // 8 Dec: many portals hide "Date Opened" (in a sample of 60 empty Zoho companies, 19 listed only undated openings, all
    // dropped before). A listed opening is open now: it is kept, dated when first seen (FetchedJob.undated).
    const opened = asDate(job.Date_Opened);
    const postedAt = opened ?? new Date();
    if (!title) continue;
    const location = [job.City, job.State, job.Country].filter((part) => part?.trim()).join(", ");
    const remote = job.Remote_Job === true;
    // Experience is a field of its own ("1-3 years"): kept with the description so the tags read it.
    const description = plainText([job.Work_Experience ? `Experience: ${job.Work_Experience}` : "", job.Job_Description ?? ""].join(" "));
    jobs.push({
      externalId,
      title,
      location: remote ? `Remote, ${location}`.replace(/, $/, "") : location,
      description,
      applyUrl: `${page.portal.url}/${job.id}/${title.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")}`,
      postedAt,
      isRemote: remote,
      ...(opened ? {} : { undated: true }),
      ...(listOnly ? { listOnly: true } : {}),
      raw: { id: job.id, title, location, remote, jobType: job.Job_Type ?? null, dateOpened: job.Date_Opened ?? null, ...(detailRead ? { detailRead } : {}) },
    });
  }
  return jobs;
}

/** The company's name from the portal's title ("Jobs at addMatrix", "Arting Digital Private Limited - …"). */
export async function zohoName(slug: string) {
  const page = await readZohoPortal(slug).catch(() => null);
  const name = page?.title.replace(/^(jobs|careers)\s+at\s+/i, "").replace(/\s+-\s+.*$/, "").replace(/\s+(careers|jobs)$/i, "");
  return name?.replace(/\b(private|pvt\.?)\s+(limited|ltd\.?)|\b(ltd|limited|inc|llc)\.?$/gi, "").replace(/[\s,]+$/, "").trim() || null;
}
