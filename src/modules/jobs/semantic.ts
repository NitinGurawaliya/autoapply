import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { z } from "zod";
import { callJson, embed, embeddingModel, similarityScale } from "@/lib/llm";
import { ADJACENT, classifyTitle, seniorityOf, TRACK_LABELS, tracksOf, type Track } from "./functions";
import { poolSql } from "./pool";
import { requiredYears } from "./tagging";

/**
 * Matching by meaning (owner, 10 Oct): every job and every resume becomes a vector once (OpenAI embeddings, 512
 * dimensions, stored as halfvec in Postgres), and how close a job is to the resume decides whether it is the
 * candidate's field and most of its score (match.ts). Works for any role without rules per role; facts stay rules
 * (India eligibility, years asked, level). Every step fails safe: no vector means the job waits, or the profile is
 * matched by its tracks instead. Closeness alone does not tell a product manager's job from a developer's well (both
 * near 0.5 for a developer's resume, 10 Oct), so the closest jobs are then judged by the model against the resume
 * (judgeJobs), once per resume and posting.
 */

export const SEMANTIC_DIMENSIONS = 512;
const JOB_TEXT_CHARS = 2000;
const BATCH = 200;

/** What a job is embedded from: its title, then the start of its description (usually the role and its requirements). */
export function jobText(job: { title: string; description: string }) {
  return `${job.title}\n${job.description.replace(/\s+/g, " ").slice(0, JOB_TEXT_CHARS)}`;
}

type Role = { title?: unknown; company?: unknown; summary?: unknown };
type Degree = { degree?: unknown; field?: unknown; school?: unknown };
const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** What a resume is embedded from: titles, skills, roles and degrees. Never contact details (name, email, phone). */
export function profileText(profile: { currentTitle: string | null; yearsExperience: number | null; skills: unknown; experience: unknown; education: unknown }) {
  const skills = Array.isArray(profile.skills) ? profile.skills.filter((s): s is string => typeof s === "string") : [];
  const roles = Array.isArray(profile.experience) ? (profile.experience as Role[]) : [];
  const degrees = Array.isArray(profile.education) ? (profile.education as Degree[]) : [];
  return [
    profile.currentTitle ? `${profile.currentTitle}${profile.yearsExperience != null ? `, ${profile.yearsExperience} years of experience` : ""}` : "",
    skills.length ? `Skills: ${skills.join(", ")}` : "",
    ...roles.slice(0, 6).map((role) => [str(role.title), str(role.summary).slice(0, 400)].filter(Boolean).join(": ")),
    ...degrees.slice(0, 2).map((d) => [str(d.degree), str(d.field)].filter(Boolean).join(", ")),
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 6000);
}

const literal = (vector: number[]) => `[${vector.map((x) => x.toFixed(5)).join(",")}]`;

/**
 * Embeds open jobs that have no vector yet (new, or changed since: ingest clears it), India-eligible ones first, up to
 * `max` per call. Returns how many were embedded.
 */
export async function embedPendingJobs(max = 20000, deadline?: number) {
  let done = 0;
  while (done < max && (!deadline || Date.now() < deadline)) {
    const rows = await db.$queryRaw<Array<{ id: string; title: string; description: string }>>`
      SELECT id, title, description FROM "Job"
      WHERE embedding IS NULL AND "closedAt" IS NULL AND source <> 'mock'
      ORDER BY (eligibility IN ('india', 'remote_india')) DESC, "postedAt" DESC
      LIMIT ${Math.min(BATCH, max - done)}`;
    if (rows.length === 0) break;
    const vectors = await embed(rows.map(jobText), { dimensions: SEMANTIC_DIMENSIONS, lane: "background" });
    await db.$executeRaw`
      UPDATE "Job" j SET embedding = v.e::halfvec
      FROM unnest(${rows.map((row) => row.id)}::text[], ${vectors.map(literal)}::text[]) AS v(id, e)
      WHERE j.id = v.id`;
    done += rows.length;
  }
  return done;
}

/** Drops the vectors of jobs whose text changed, so embedPendingJobs makes new ones. */
export async function forgetJobVectors(ids: string[]) {
  if (ids.length === 0) return;
  await db.$executeRaw`UPDATE "Job" SET embedding = NULL WHERE id = ANY(${ids}::text[])`;
}

type ProfileForVector = { id: string; currentTitle: string | null; yearsExperience: number | null; skills: unknown; experience: unknown; education: unknown; embeddedFrom?: string | null };

/**
 * The resume's vector as a pgvector literal, made again only when the text it comes from changed. Null when it cannot
 * be made (no API key, the API is down): the caller then matches by tracks.
 */
export async function profileVector(profile: ProfileForVector): Promise<string | null> {
  const text = profileText(profile);
  if (!text) return null;
  // The model is part of the hash (30 Nov, OpenAI → Vertex): a switch makes the resume's vector again.
  const model = embeddingModel();
  const hash = createHash("md5").update(model === "text-embedding-3-small" ? text : `${model}:${text}`).digest("hex");
  if (profile.embeddedFrom === hash) {
    const rows = await db.$queryRaw<Array<{ v: string | null }>>`SELECT embedding::text AS v FROM "Profile" WHERE id = ${profile.id}`;
    if (rows[0]?.v) return rows[0].v;
  }
  try {
    const [vector] = await embed([text], { dimensions: SEMANTIC_DIMENSIONS });
    const value = literal(vector);
    await db.$executeRaw`UPDATE "Profile" SET embedding = ${value}::halfvec, "embeddedFrom" = ${hash} WHERE id = ${profile.id}`;
    return value;
  } catch (error) {
    console.error(`profile vector: ${error instanceof Error ? error.message.slice(0, 80) : "failed"}`);
    return null;
  }
}

/** How close one job is to the resume (cosine similarity), or null when either has no vector. */
export async function jobSimilarity(jobId: string, vector: string | null) {
  if (!vector) return null;
  const { a, b } = similarityScale("job");
  const rows = await db.$queryRaw<Array<{ s: number | null }>>`
    SELECT CASE WHEN embedding IS NULL THEN NULL ELSE ((1 - (embedding <=> ${vector}::halfvec)) - ${b}::float8) / ${a}::float8 END AS s FROM "Job" WHERE id = ${jobId}`;
  return rows[0]?.s ?? null;
}

export type Fit = "strong" | "good" | "stretch" | "no";
/** `quote`: the requirement line the fit path's verdict rests on (fit.ts, P6); the old path has none. */
export type Judgement = { fit: Fit; why: string; quote?: string | null };

const judgeSchema = z.object({
  results: z.array(z.object({ n: z.number().int(), field: z.enum(["same", "close", "related", "different"]), why: z.string() })),
});
const JUDGE_BATCH = 40;
const JUDGE_PARALLEL = 4;

// Part of the cache key: a change to the prompt or the rules judges every job again.
const JUDGE_VERSION = "8";
// The model says only how close the work is (what it is good at); the level is code (levelFit), measured on
// scripts/judge-test.ts: asked to apply years and levels itself, gpt-4o-mini got the arithmetic wrong.
const JUDGE_SYSTEM = `You match one job seeker with job postings. You get the candidate's resume summary and numbered jobs (title and the start of what the job needs). For each job say only how close the WORK is to the candidate's own work, ignoring seniority and years:
- same: the candidate's own field and specialty (a full-stack developer and a full-stack or web role; a data scientist and a data scientist or analytics role).
- close: the same field, a neighbouring specialty (data science and ML engineering; backend and full-stack; SOC / detection and application or cloud security; frontend and mobile).
- related: a different specialty they could move into with their skills (a developer and DevOps or QA automation; a data scientist and data engineering).
- different: another kind of work (for a developer: sales, recruiting, product or program management, design, writing, finance, operations; for a data scientist: frontend or mobile engineering).
Judge skills only from the summary; do not assume skills it does not list.
"why": at most 10 words, spoken to the candidate as "you", about the work only (e.g. "React and Node full-stack work, like yours", "A sales role, not engineering").
Return {"results":[{"n","field","why"}]} with one entry per job.`;

type JudgedJob = { title: string; description: string };
const jobBrief = (job: JudgedJob, n: number) => ({ n, title: job.title, needs: job.description.replace(/\s+/g, " ").slice(0, 600) });

const ORDER: Fit[] = ["no", "stretch", "good", "strong"];
const atMost = (fit: Fit, cap: Fit) => ORDER[Math.min(ORDER.indexOf(fit), ORDER.indexOf(cap))];
const FROM_FIELD: Record<"same" | "close" | "related" | "different", Fit> = { same: "strong", close: "good", related: "stretch", different: "no" };
const FIELDS = ["different", "related", "close", "same"] as const;
type Field = (typeof FIELDS)[number];

/**
 * The least the work can be, from the job title's track (functions.ts) and the candidate's tracks: their own track is at
 * least close, a neighbouring one (a plain "Software Engineer" for a web developer) at least related. Asked about 40
 * jobs at once, gpt-4o-mini called frontend, backend and full-stack roles "different" for a full-stack developer (2,140
 * of 2,332 verdicts "no", 19 Oct), and said close for the same jobs asked a few at a time; the title's track is code and
 * does not drift. Returns the floor and the track that gave it.
 */
export function trackFloor(title: string, candidateTracks: string[]): { field: Field; track: Track | null } {
  // The title's track, and any web track it names outright ("Platform Engineer - Full Stack" is filed under DevOps).
  const tracks = [classifyTitle(title).track, ...NAMED.filter(([, pattern]) => pattern.test(title)).map(([track]) => track)].filter((track): track is Track => Boolean(track));
  const floorOf = (track: Track): Field => {
    if (candidateTracks.includes(track)) return "close";
    if (candidateTracks.some((own) => (ADJACENT[own as Track] ?? []).includes(track))) return "related";
    return "different";
  };
  let best: { field: Field; track: Track | null } = { field: "different", track: null };
  for (const track of tracks) {
    const field = floorOf(track);
    if (FIELDS.indexOf(field) > FIELDS.indexOf(best.field)) best = { field, track };
  }
  return best;
}
const NAMED: Array<[Track, RegExp]> = [
  ["fullstack", /\bfull[\s-]?stack\b/i],
  ["frontend", /\bfront[\s-]?end\b/i],
  ["backend", /\bback[\s-]?end\b/i],
];

/**
 * The verdict from how close the work is (the model) and the level (code): years asked over the candidate's cap it
 * (1 more → good at best, 2 → stretch, 3+ → no); staff, lead or manager titles need 4+ years; senior titles need 3+
 * (2 → stretch); intern and entry roles are not for 5+ years. Returns the fit and what to add to the reason.
 */
export function levelFit(field: keyof typeof FROM_FIELD, job: JudgedJob, years: number | null): { fit: Fit; note: string | null } {
  return levelOn(FROM_FIELD[field], job.title, requiredYears(job.title, job.description), years);
}

/**
 * How many years a job asks beyond the candidate's (0 when it asks none, or no more). Owner, 8 Dec: a fresher is not
 * short for a "1 year" job; most companies take freshers for those, so for under a year of experience 1 year asks none.
 */
export function yearsOver(asks: number | null, years: number | null | undefined) {
  if (asks == null) return 0;
  const have = years ?? 0;
  if (have < 1 && asks <= 1) return 0;
  return Math.round(asks - have);
}

/** The level rules of levelFit on a verdict already made (the fit path, P6, passes the job's stored years asked). */
export function levelOn(start: Fit, title: string, asks: number | null, years: number | null): { fit: Fit; note: string | null } {
  let fit = start;
  if (fit === "no") return { fit, note: null };
  const have = years ?? 0;
  const more = yearsOver(asks, years);
  const level = seniorityOf(title);
  let note: string | null = null;
  if (more >= 3) return { fit: "no", note: `asks ${more} more years than you have` };
  if (more === 2) fit = atMost(fit, "stretch");
  if (more === 1) fit = atMost(fit, "good");
  if (more > 0) note = `asks ${more} more ${more === 1 ? "year" : "years"} than you have`;
  if ((level === "staff" || level === "manager") && have < 4) return { fit: "no", note: `a ${level === "staff" ? "staff or lead" : "manager"} role` };
  if (level === "staff" || level === "manager") fit = atMost(fit, "stretch");
  if (level === "senior" && have < 2) return { fit: "no", note: "a senior role" };
  if (level === "senior" && have < 3) fit = atMost(fit, "stretch");
  if ((level === "intern" || level === "entry") && have >= 5) return { fit: "no", note: `an ${level === "intern" ? "intern" : "entry-level"} role` };
  return { fit, note };
}

/** One call: the verdict on each of these jobs (by index) for this candidate. No cache (judgeJobs caches). */
export async function judgeBatch(candidate: { summary: string; years: number | null; tracks?: string[] }, jobs: JudgedJob[]): Promise<Map<number, Judgement>> {
  const verdict = await callJson(judgeSchema, JUDGE_SYSTEM, JSON.stringify({ candidate: candidate.summary.slice(0, 2500), jobs: jobs.map(jobBrief) }));
  const out = new Map<number, Judgement>();
  for (const result of verdict.results) {
    if (result.n < 0 || result.n >= jobs.length || out.has(result.n)) continue;
    const floor = trackFloor(jobs[result.n].title, candidate.tracks ?? []);
    const raised = FIELDS.indexOf(floor.field) > FIELDS.indexOf(result.field);
    const field = raised ? floor.field : result.field;
    const { fit, note } = levelFit(field, jobs[result.n], candidate.years);
    // Raised by the title's track: the model's "why" argued the other way, so the reason says what the floor saw.
    const why = raised && floor.track
      ? // The floor knows only the title's track, so it says so (Phase N1), not that the work is like the candidate's.
        `${TRACK_LABELS[floor.track]} work, ${floor.field === "close" ? "one of your tracks" : "near your tracks"}`
      : result.why.trim().replace(/[.\s]+$/, "");
    // A job kept despite a gap already says so in its score's reason ("Asks for about 3+ years, you have 1"); one
    // left out says why instead of what the work is.
    const reason = fit === "no" && note && field !== "different" ? `${note[0].toUpperCase()}${note.slice(1)}` : why;
    out.set(result.n, { fit, why: reason.slice(0, 140) });
  }
  return out;
}

/** Where verdicts are cached: JobJudgement for the feed; the eval (P2) passes its own, which never writes JobJudgement. */
export type JudgementStore = {
  read(profileId: string, jobIds: string[]): Promise<Array<{ jobId: string; fromHash: string; jobHash: string; fit: string; why: string }>>;
  write(profileId: string, fromHash: string, rows: Array<{ jobId: string; jobHash: string; fit: Fit; why: string }>): Promise<void>;
};

const jobJudgementStore: JudgementStore = {
  read: (profileId, jobIds) => db.jobJudgement.findMany({ where: { profileId, jobId: { in: jobIds } } }),
  async write(profileId, fromHash, rows) {
    await db.$transaction([
      db.jobJudgement.deleteMany({ where: { profileId, jobId: { in: rows.map((row) => row.jobId) } } }),
      db.jobJudgement.createMany({ data: rows.map((row) => ({ profileId, fromHash, ...row })), skipDuplicates: true }),
    ]);
  },
};

/**
 * The model's verdict for each job against this resume, cached in JobJudgement (or `store`) until the resume or the
 * posting changes. Jobs the model leaves out, or a failed call, are missing from the result (the caller scores them by
 * closeness alone, more strictly).
 */
/** What a cached verdict was judged from: the prompt version, the years, the tracks and the resume summary. A change
 * re-judges every job; the daily set (daily.ts) keeps it in its basis, so the set is rebuilt from the new verdicts. */
export function judgeFromHash(profile: Parameters<typeof profileText>[0] & { tracks?: string[] | null }) {
  return createHash("md5").update(`${JUDGE_VERSION}\n${profile.yearsExperience ?? ""}\n${tracksOf(profile).join(",")}\n${profileText(profile)}`).digest("hex");
}

export async function judgeJobs(
  profile: { id: string; embeddedFrom?: string | null } & Parameters<typeof profileText>[0],
  /** Without a description, a job's text is read only when it has no valid cached verdict (16 Oct: a new user's feed
   * read every description just to check its cache, about 1 s a batch of 150). */
  jobs: Array<{ id: string; title: string; description?: string; contentHash: string | null }>,
  store: JudgementStore = jobJudgementStore,
  options: { cachedOnly?: boolean } = {},
): Promise<Map<string, Judgement>> {
  const out = new Map<string, Judgement>();
  if (jobs.length === 0) return out;
  const summary = profileText(profile);
  const tracks = tracksOf(profile);
  const fromHash = judgeFromHash(profile);
  const hashOf = (job: { contentHash: string | null }) => job.contentHash ?? "none";
  const cached = await store.read(profile.id, jobs.map((job) => job.id));
  const valid = new Map(cached.map((row) => [row.jobId, row]));
  const missing = jobs.filter((job) => {
    const row = valid.get(job.id);
    if (row && row.fromHash === fromHash && row.jobHash === hashOf(job)) {
      out.set(job.id, { fit: row.fit as Fit, why: row.why });
      return false;
    }
    return true;
  });
  // Cached verdicts only (X6: a count on the job page never calls the model).
  if (options.cachedOnly) return out;
  const unread = missing.filter((job) => job.description == null).map((job) => job.id);
  const texts = unread.length > 0 ? new Map((await db.job.findMany({ where: { id: { in: unread } }, select: { id: true, description: true } })).map((row) => [row.id, row.description])) : new Map<string, string>();
  const toJudge = missing.map((job) => ({ ...job, description: job.description ?? texts.get(job.id) ?? "" }));
  const batches: (typeof toJudge)[] = [];
  for (let i = 0; i < toJudge.length; i += JUDGE_BATCH) batches.push(toJudge.slice(i, i + JUDGE_BATCH));
  const fresh: Array<{ jobId: string; fit: Fit; why: string; jobHash: string }> = [];
  for (let i = 0; i < batches.length; i += JUDGE_PARALLEL) {
    await Promise.all(
      batches.slice(i, i + JUDGE_PARALLEL).map(async (batch) => {
        try {
          const verdicts = await judgeBatch({ summary, years: profile.yearsExperience, tracks }, batch);
          for (const [n, judgement] of verdicts) {
            const job = batch[n];
            if (out.has(job.id)) continue;
            out.set(job.id, judgement);
            fresh.push({ jobId: job.id, jobHash: hashOf(job), ...judgement });
          }
        } catch (error) {
          console.error(`judge jobs: ${error instanceof Error ? error.message.slice(0, 80) : "failed"}`);
        }
      }),
    );
  }
  if (fresh.length > 0) await store.write(profile.id, fromHash, fresh);
  return out;
}

// Phase M3 (docs/job-match/TDD.md §4.2, §4.5): which of a job's tech skills (Job.skills, found by the fixed vocabulary
// in skills.ts) the posting requires. The model only labels terms it is given: anything else it returns is dropped, so
// it can never add a skill. No profile data is sent; comparing with the candidate is code (skills.ts compareSkills).
const LEVELS_BATCH = 10;
const LEVELS_PARALLEL = 4;
const LEVELS_DESCRIPTION_CHARS = 3000;
const levelsSchema = z.object({ results: z.array(z.object({ n: z.number().int(), required: z.array(z.string()) })) });
const LEVELS_SYSTEM = `You read job postings. Each job comes with its title, its description and "skills": tech skills found in its text. For each job, list which of those skills the job REQUIRES of the candidate.
Required: named under requirements, qualifications, "must have", "you have", "you will need", "strong experience in", "proficiency in", or as the core of the work when the posting does not separate required from preferred.
Not required: "nice to have", "preferred", "bonus", "a plus", "good to have", "exposure to", "familiarity with", or only part of the company's description, products or clients.
Choose only from that job's "skills", spelled exactly as given. Never add a skill that is not in its list. An empty list is fine.
Return {"results":[{"n","required":[...]}]} with one entry per job.`;

type LevelJob = { title: string; description: string; skills: string[] };

/** One call: the required subset of each job's skills, by index. Terms outside a job's own list are dropped. */
export async function skillLevelsBatch(jobs: LevelJob[]): Promise<Map<number, string[]>> {
  const payload = jobs.map((job, n) => ({ n, title: job.title, description: job.description.replace(/\s+/g, " ").slice(0, LEVELS_DESCRIPTION_CHARS), skills: job.skills }));
  const answer = await callJson(levelsSchema, LEVELS_SYSTEM, JSON.stringify({ jobs: payload }), { lane: "background" });
  const out = new Map<number, string[]>();
  for (const result of answer.results) {
    const job = jobs[result.n];
    if (!job || out.has(result.n)) continue;
    const own = new Map(job.skills.map((skill) => [skill.toLowerCase(), skill]));
    const required = [...new Set(result.required.map((skill) => own.get(skill.trim().toLowerCase())).filter((skill): skill is string => Boolean(skill)))];
    // Kept in the job's own order (first mention), whatever order the model used.
    out.set(result.n, job.skills.filter((skill) => required.includes(skill)));
  }
  return out;
}

/**
 * Labels the feed's pool jobs (reading.ts poolSql) whose skills have no current label (skillsHash ≠ contentHash),
 * newest first, at most `max`, until the deadline. A failed batch stays unlabelled for the next run; the card then
 * shows its skills unsplit. Returns how many were labelled.
 */
export async function labelPendingSkills(max = Number(process.env.SKILL_LEVELS_PER_RUN ?? 2000), deadline?: number) {
  let done = 0;
  let failed = 0;
  // A job the model left out is not asked again in the same run.
  const tried: string[] = [];
  while (done + failed < max && (!deadline || Date.now() < deadline)) {
    const rows = await db.$queryRaw<Array<{ id: string; title: string; description: string; skills: string[]; hash: string }>>`
      SELECT id, title, description, skills, COALESCE("contentHash", 'none') AS hash FROM "Job" j
      WHERE ${poolSql("j")} AND cardinality(skills) > 0
        AND "skillsHash" IS DISTINCT FROM COALESCE("contentHash", 'none') AND NOT (id = ANY(${tried}::text[]))
      ORDER BY "postedAt" DESC
      LIMIT ${Math.min(LEVELS_BATCH * LEVELS_PARALLEL, max - done - failed)}`;
    if (rows.length === 0) break;
    tried.push(...rows.map((row) => row.id));
    const batches: (typeof rows)[] = [];
    for (let i = 0; i < rows.length; i += LEVELS_BATCH) batches.push(rows.slice(i, i + LEVELS_BATCH));
    const labelled: Record<string, { required: string[]; hash: string }> = {};
    await Promise.all(
      batches.map(async (batch) => {
        try {
          const levels = await skillLevelsBatch(batch);
          for (const [n, required] of levels) labelled[batch[n].id] = { required, hash: batch[n].hash };
        } catch (error) {
          console.error(`skill levels: ${error instanceof Error ? error.message.slice(0, 80) : "failed"}`);
        }
      }),
    );
    const count = Object.keys(labelled).length;
    if (count > 0) {
      await db.$executeRaw`
        UPDATE "Job" AS j SET "skillsRequired" = ARRAY(SELECT jsonb_array_elements_text(v.l -> 'required')), "skillsHash" = v.l ->> 'hash'
        FROM jsonb_each(${JSON.stringify(labelled)}::jsonb) AS v(id, l)
        WHERE j.id = v.id`;
    }
    done += count;
    failed += rows.length - count;
    // A whole round failing (no API key, the API down) ends the run; the next run tries again.
    if (count === 0) break;
  }
  return { labelled: done, failed };
}
