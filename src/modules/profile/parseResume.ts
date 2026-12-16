import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { upsert } from "@/modules/answers";
import { onWorkers } from "@/lib/cloudflare";
import { callJson } from "@/lib/llm";
import { db } from "@/lib/db";
import { forgetFeed } from "@/lib/feed-cache";
import { realEmail } from "@/lib/placeholder-email";
import { storage } from "@/lib/storage";
import { placeholder, profileSchema, type ParsedProfile } from "./profileSchema";
import { sampleProfile } from "./sampleProfile";

const SYSTEM = `Extract only facts written in the resume. If a field is missing, use null or an empty array. Do not guess, infer, or fill placeholders.
Return JSON with keys: fullName, email, phone, city, country, linkedin, github, portfolio, yearsExperience, currentTitle, currentCompany, skills, experience, education.
experience items: title, company, start, end, summary.
education items: school, degree, year.
yearsExperience is a number or null. skills is an array of strings.`;

type PdfParser = {
  getText: () => Promise<{ text: string }>;
  destroy: () => Promise<void>;
};

type PdfParseModule = {
  PDFParse: (new (options: { data: Uint8Array; CanvasFactory?: unknown }) => PdfParser) & { setWorker: (worker: string) => void };
};
type PdfWorkerModule = { getData: () => string; CanvasFactory: unknown };

// Name and email may be missing from the text (in a header image, or an email only behind a link): the read still
// counts, and saveParsedResume takes them from the profile or the Google account. Before 2 Nov such a resume was
// refused as "could not read your resume", replacing one included.
const blankable = (max: number) => z.unknown().transform((value) => (typeof value === "string" && !placeholder(value) ? value.trim().slice(0, max) : ""));
const readSchema = profileSchema.extend({ fullName: blankable(200), email: blankable(254) });

/** Whole years from the earliest start year in the roles to now (or the latest end), null with no year at all. */
export function yearsFromRoles(roles: Array<{ start: string | null; end: string | null }>, now = new Date()) {
  const starts = roles.map((role) => Number(role.start?.match(/(19|20)\d{2}/)?.[0])).filter((year) => year > 1950);
  if (!starts.length) return null;
  const ends = roles.map((role) => (role.end && !/present|now|current|today/i.test(role.end) ? Number(role.end.match(/(19|20)\d{2}/)?.[0]) : now.getFullYear())).filter((year) => year > 1950);
  const span = Math.max(...ends) - Math.min(...starts);
  return span >= 0 && span <= 60 ? span : null;
}

let workerReady = false;

async function extractText(bytes: Uint8Array) {
  // Cloudflare cannot load pdf-parse's native canvas: the same pdf.js, built to run without one (lib/cloudflare.ts).
  if (onWorkers) {
    const { extractText: read, getDocumentProxy } = await import("unpdf");
    const { text } = await read(await getDocumentProxy(bytes.slice()), { mergePages: false });
    return text.join("\n\n").slice(0, 20000);
  }
  // pdf-parse 2 on serverless hosts (Vercel): the worker module is loaded first and handed to the parser inline, and
  // its canvas factory is passed, or the parse fails there ("fake worker", "DOMMatrix") while it works locally.
  const worker = (await import("pdf-parse/worker")) as unknown as PdfWorkerModule;
  const { PDFParse } = (await import("pdf-parse")) as unknown as PdfParseModule;
  if (!workerReady) {
    PDFParse.setWorker(worker.getData());
    workerReady = true;
  }
  // pdf.js hands the buffer to its worker, which empties (detaches) the array it was given: the parser gets a copy, so
  // the caller's bytes stay whole (18 Oct: every resume saved since 12 Oct was stored as 0 bytes and never uploaded).
  const parser = new PDFParse({ data: bytes.slice(), CanvasFactory: worker.CanvasFactory });
  try {
    const result = await parser.getText();
    // pdf-parse marks each page ("-- 1 of 2 --"), so a PDF with no text still returned text and passed the "no text"
    // check: the model read nothing and the profile was replaced by an empty one (2 Nov QA).
    return result.text.replace(/^\s*-- \d+ of \d+ --\s*$/gm, "").slice(0, 20000);
  } finally {
    await parser.destroy();
  }
}

export type ResumeFailure = "no_text" | "read_failed" | "parse_failed" | "nothing_found" | "no_name";

// Why a resume could not be read, for the logs: the error's kind and message only, never the resume's text.
const reason = (error: unknown) => (error instanceof Error ? `${error.name}: ${error.message.slice(0, 160)}` : String(error).slice(0, 160));

/**
 * The resume's text and the facts read from it. A resume that cannot be read is a failure the user is told about
 * (upload-form shows it), never a profile: before 11 Oct a failure silently saved the sample profile ("Sample Name",
 * a sample email) in production, where an application could have gone out with it. The sample is only for local
 * demos without a model key (RESUME_SAMPLE_FALLBACK=1).
 */
export async function parseResumePdf(bytes: Uint8Array): Promise<
  { ok: true; profile: ParsedProfile; resumeText: string; usedFallback: boolean } | { ok: false; failure: ResumeFailure }
> {
  const sample = process.env.RESUME_SAMPLE_FALLBACK === "1";
  let resumeText = "";
  try {
    resumeText = (await extractText(bytes)).trim();
  } catch (error) {
    console.error(`resume: could not read the PDF (${reason(error)})`);
    return sample ? { ok: true, profile: sampleProfile, resumeText: "", usedFallback: true } : { ok: false, failure: "read_failed" };
  }
  if (!resumeText) {
    // A scanned resume (an image of text) has no text to read.
    console.error("resume: the PDF has no text (scanned?)");
    return sample ? { ok: true, profile: sampleProfile, resumeText: "", usedFallback: true } : { ok: false, failure: "no_text" };
  }

  try {
    const cacheKey = createHash("sha256").update(resumeText).digest("hex");
    const profile = await callJson(readSchema, SYSTEM, resumeText, { cacheKey });
    // Nothing about the work read from the text (not a resume, or unreadable): it never replaces a profile.
    if (!profile.currentTitle && !profile.skills.length && !profile.experience.length && !profile.education.length) {
      console.error("resume: no title, skills, roles or education in the text");
      return { ok: false, failure: "nothing_found" };
    }
    // No stated total (12 Dec: a 2019-to-now resume read as a fresher): the span from the earliest role's start year.
    if (profile.yearsExperience == null) profile.yearsExperience = yearsFromRoles(profile.experience);
    return { ok: true, profile, resumeText, usedFallback: false };
  } catch (error) {
    console.error(`resume: could not read the facts from the text (${reason(error)})`);
    return sample ? { ok: true, profile: sampleProfile, resumeText, usedFallback: true } : { ok: false, failure: "parse_failed" };
  }
}

function addAnswer(
  rows: Array<{ key: string; question: string; answer: string }>,
  key: string,
  question: string,
  answer: string | number | null,
) {
  if (answer == null) return;
  const text = String(answer).trim();
  if (!text) return;
  rows.push({ key, question, answer: text });
}

export function resumeAnswers(profile: ParsedProfile) {
  const [first = "", ...rest] = profile.fullName.trim().split(/\s+/);
  const rows: Array<{ key: string; question: string; answer: string }> = [];
  addAnswer(rows, "first_name", "First name", first);
  addAnswer(rows, "last_name", "Last name", rest.join(" "));
  addAnswer(rows, "full_name", "Full name", profile.fullName);
  addAnswer(rows, "email", "Email", profile.email);
  addAnswer(rows, "phone", "Phone", profile.phone);
  addAnswer(rows, "city", "City", profile.city);
  addAnswer(rows, "country", "Country", profile.country);
  addAnswer(rows, "linkedin", "LinkedIn", profile.linkedin);
  addAnswer(rows, "github", "GitHub", profile.github);
  addAnswer(rows, "portfolio", "Portfolio", profile.portfolio);
  addAnswer(rows, "years_experience", "Years of experience", profile.yearsExperience);
  addAnswer(rows, "current_title", "Current title", profile.currentTitle);
  addAnswer(rows, "current_company", "Current company", profile.currentCompany);
  return rows;
}

/** Details about the person: kept on a new resume (they may have been corrected by hand); a blank one is filled. */
export const CORE_FIELDS = ["fullName", "email", "phone", "city", "country", "linkedin", "github", "portfolio"] as const;
type CoreField = (typeof CORE_FIELDS)[number];
type ExistingProfile = { [K in CoreField]?: string | null } & { skills?: unknown; experience?: unknown; education?: unknown; currentTitle?: string | null };

/** What a replaced resume changed, shown on the review screen before anything is used. */
export type ResumeChanges = {
  replaced: boolean;
  skillsAdded: string[];
  skillsRemoved: string[];
  rolesAdded: string[];
  rolesRemoved: string[];
  title: { from: string | null; to: string | null } | null;
  educationChanged: boolean;
  /** Core details the new resume had differently, kept as they were. */
  keptCore: CoreField[];
};

const asList = (value: unknown) => (Array.isArray(value) ? value : []);
const role = (r: { title?: string | null; company?: string | null }) => [r?.title, r?.company].filter(Boolean).join(" at ");
const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/**
 * A new resume over an existing profile (18 Oct, owner): the person's details stay (a blank one is filled), the resume's
 * content (skills, roles, projects, education, title, years, text) is replaced. A first resume takes everything.
 */
export function mergeResumeProfile(existing: ExistingProfile | null, parsed: ParsedProfile) {
  const keep = (field: CoreField) => (existing?.[field]?.trim() ? existing[field]! : (parsed[field] ?? null));
  // Name and email are never blank (profileSchema): the parsed one stands in when the profile had none.
  const core = {
    fullName: keep("fullName") ?? parsed.fullName,
    email: keep("email") ?? parsed.email,
    phone: keep("phone"),
    city: keep("city"),
    country: keep("country"),
    linkedin: keep("linkedin"),
    github: keep("github"),
    portfolio: keep("portfolio"),
  };
  const oldSkills = asList(existing?.skills).map(String);
  const newSkills = parsed.skills.map(String);
  const oldRoles = asList(existing?.experience).map((r) => role(r as { title?: string; company?: string })).filter(Boolean);
  const newRoles = parsed.experience.map((r) => role(r as { title?: string; company?: string })).filter(Boolean);
  const changes: ResumeChanges = {
    replaced: Boolean(existing),
    skillsAdded: newSkills.filter((x) => !oldSkills.some((y) => same(x, y))),
    skillsRemoved: oldSkills.filter((x) => !newSkills.some((y) => same(x, y))),
    rolesAdded: newRoles.filter((x) => !oldRoles.some((y) => same(x, y))),
    rolesRemoved: oldRoles.filter((x) => !newRoles.some((y) => same(x, y))),
    title: existing && !same(existing.currentTitle, parsed.currentTitle) ? { from: existing.currentTitle ?? null, to: parsed.currentTitle ?? null } : null,
    educationChanged: Boolean(existing) && JSON.stringify(asList(existing?.education)) !== JSON.stringify(parsed.education),
    keptCore: existing ? CORE_FIELDS.filter((field) => existing[field]?.trim() && parsed[field]?.trim() && !same(existing[field], parsed[field])) : [],
  };
  return { core, changes };
}

/**
 * Y10 (docs/whatsapp-onboarding/TDD.md 4.3): how a phone-made user's resume is saved. `emailLater`: a resume without an
 * email still saves, with an empty `Profile.email` the chat's email step fills (the runner refuses an empty one,
 * `profile_email_missing`). `nameFallback`: the name when the resume has none (the WhatsApp profile name). `isTest`: a
 * new profile is a test profile (a number in WHATSAPP_TEST_NUMBERS); an existing profile's flag is never changed here.
 */
export type SaveResumeOptions = { emailLater?: boolean; nameFallback?: string | null; isTest?: boolean };

export async function ingestResume(userId: string, bytes: Uint8Array, options: SaveResumeOptions = {}) {
  const parsed = await parseResumePdf(bytes);
  // Nothing is saved for a resume that could not be read: the profile the user had stays as it was.
  if (!parsed.ok) return { ok: false as const, failure: parsed.failure };
  return saveParsedResume(userId, bytes, parsed, options);
}

/** Stores the file and what was read from it (the merge rules above); separate so it can be tested without the model. */
export async function saveParsedResume(userId: string, bytes: Uint8Array, parsed: { profile: ParsedProfile; resumeText: string; usedFallback: boolean }, options: SaveResumeOptions = {}) {
  const key = `resumes/${userId}/resume.pdf`;
  // Never store an empty file: job forms cannot upload it (Greenhouse waits forever) and the run fails late.
  if (bytes.length === 0) return { ok: false as const, failure: "read_failed" as const };
  const [existing, account] = await Promise.all([db.profile.findUnique({ where: { userId } }), db.user.findUnique({ where: { id: userId }, select: { name: true, email: true } })]);
  const { core, changes } = mergeResumeProfile(existing, parsed.profile);
  // Not on the resume and no profile yet: the Google account's name and email, which the review screen shows to check.
  // A phone-made user's account email is a placeholder and is never taken (Y10); their name may come from WhatsApp.
  core.fullName = core.fullName.trim() || account?.name?.trim() || options.nameFallback?.trim() || "";
  core.email = realEmail(core.email) || realEmail(account?.email);
  if (!core.fullName || (!core.email && !options.emailLater)) return { ok: false as const, failure: "no_name" as const };
  await storage.put(key, bytes, "application/pdf", userId);
  const data = {
    resumeKey: key,
    resumeText: parsed.resumeText,
    ...core,
    yearsExperience: parsed.profile.yearsExperience,
    currentTitle: parsed.profile.currentTitle,
    currentCompany: parsed.profile.currentCompany,
    skills: parsed.profile.skills as Prisma.InputJsonValue,
    experience: parsed.profile.experience as Prisma.InputJsonValue,
    education: parsed.profile.education as Prisma.InputJsonValue,
    rawJson: parsed.profile as Prisma.InputJsonValue,
  };
  await db.profile.upsert({
    where: { userId },
    create: { userId, ...data, isTest: options.isTest ?? false },
    update: data,
  });
  forgetFeed(userId);
  // The kept details, never over an answer the user gave themselves.
  const own = new Set((await db.answer.findMany({ where: { userId, source: "user" }, select: { key: true } })).map((row) => row.key));
  for (const row of resumeAnswers({ ...parsed.profile, ...core })) {
    if (!own.has(row.key)) await upsert(userId, { ...row, source: "resume" });
  }
  // The AI's "best project" draft came from the old resume: drafted again from the new one when a form asks. One the
  // user wrote or edited themselves stays.
  if (changes.replaced) await db.answer.deleteMany({ where: { userId, key: "essay_best_project", source: "ai_draft" } });
  return { ok: true as const, usedFallback: parsed.usedFallback, changes };
}
