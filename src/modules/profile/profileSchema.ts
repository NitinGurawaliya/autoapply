import { z } from "zod";

/**
 * A placeholder the model wrote for a missing value ("null", "N/A", "Not found"), which is no value: gpt-4o-mini
 * returned the string "null" for a resume's missing name and email in 1 of 4 reads (2 Nov QA), and it was stored.
 */
export const placeholder = (text: string) => /^(null|undefined|none|nil|n\/?a|-+|not (found|provided|available|listed|mentioned))$/i.test(text.trim());

// Text from a parsed resume or an edit form is cut to a sane length, never rejected: a long summary must not lose
// the whole profile, and nothing unbounded is stored.
function nullableText(max = 500) {
  return z.preprocess((value) => {
    if (typeof value !== "string" || placeholder(value)) return null;
    const trimmed = value.trim().slice(0, max);
    return trimmed.length > 0 ? trimmed : null;
  }, z.string().nullable());
}

// A link must be an address: a resume's link text ("LinkedIn") read as the link is dropped, or a job form gets a value
// it rejects (30 Oct: Ashby refused Dhanush's LinkedIn twice and the run failed). A bare "linkedin.com/in/x" gets https://.
export function toLink(value: unknown, max = 300): string | null {
  if (typeof value !== "string" || placeholder(value)) return null;
  const trimmed = value.trim().slice(0, max);
  if (!trimmed || /\s/.test(trimmed)) return null;
  try {
    const link = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    return new URL(link).hostname.includes(".") ? link : null;
  } catch {
    return null;
  }
}

function nullableLink(max = 300) {
  return z.preprocess((value) => toLink(value, max), z.string().nullable());
}

/**
 * The link fields a user typed that are not addresses. Resume parsing drops such a value quietly (above); a user's own
 * edit must not, or a typo erases the link they had saved (e2e finding 10, 18 Nov).
 */
export function invalidLinks(raw: Record<string, unknown> | null): string[] {
  return ["linkedin", "github", "portfolio"].filter((key) => {
    const value = raw?.[key];
    return typeof value === "string" && value.trim() !== "" && !placeholder(value) && toLink(value) === null;
  });
}

// A missing value comes back from the model as null as often as absent (12 Dec: a degree with no school name failed the
// whole resume read), so both are "".
const short = (max: number) => z.preprocess((value) => (value == null ? "" : value), z.string()).transform((value) => value.slice(0, max));

export const experienceItemSchema = z.object({
  title: short(200),
  company: short(200),
  start: nullableText(40),
  end: nullableText(40),
  summary: nullableText(2000),
});

export const educationItemSchema = z.object({
  school: short(200),
  degree: nullableText(200),
  year: nullableText(40),
});

export const profileSchema = z.object({
  fullName: z.string().trim().min(1).max(200),
  email: z.string().trim().min(1).max(254),
  phone: nullableText(40),
  city: nullableText(120),
  country: nullableText(120),
  linkedin: nullableLink(),
  github: nullableLink(),
  portfolio: nullableLink(),
  yearsExperience: z.preprocess((value) => {
    if (value == null || value === "") return null;
    const number = typeof value === "number" ? value : Number(value);
    // Years out of range are no answer (e2e 18 Nov: -5 was saved and read as experience).
    return Number.isFinite(number) && number >= 0 && number <= 60 ? number : null;
  }, z.number().nullable()),
  currentTitle: nullableText(200),
  currentCompany: nullableText(200),
  skills: z.preprocess((value) => {
    if (Array.isArray(value)) {
      return value.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim().slice(0, 80)).slice(0, 100);
    }
    if (typeof value === "string") {
      return value.split(",").map((item) => item.trim().slice(0, 80)).filter(Boolean).slice(0, 100);
    }
    return [];
  }, z.array(z.string())),
  experience: z.preprocess((value) => {
    if (!Array.isArray(value)) return [];
    return value.filter((item) => item && typeof item === "object").slice(0, 30);
  }, z.array(experienceItemSchema)).transform((items) => items.filter((item) => item.title || item.company)),
  education: z.preprocess((value) => {
    if (!Array.isArray(value)) return [];
    return value.filter((item) => item && typeof item === "object").slice(0, 20);
  }, z.array(educationItemSchema)).transform((items) => items.filter((item) => item.school || item.degree)),
});

export type ParsedProfile = z.infer<typeof profileSchema>;
