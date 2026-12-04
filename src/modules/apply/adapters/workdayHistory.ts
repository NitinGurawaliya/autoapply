import { z } from "zod";

/**
 * The candidate's work history for Workday's My Experience (4 Dec: 10 of 12 Workday applications carried no job and
 * most no school, because the sections were collapsed behind "Add"). Read from Profile.experience / Profile.education
 * (JSON from the resume parse), checked here with Zod: one entry per job and per school, newest first, a few at most.
 */

export const HISTORY_CAP = 5;

const text = (max: number) =>
  z.preprocess((value) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : typeof value === "number" ? String(value) : ""), z.string());

const jobSchema = z.object({ title: text(200), company: text(200), location: text(120), start: text(40), end: text(40), summary: text(2000) });
const schoolSchema = z.object({
  school: text(200),
  degree: text(200),
  field: text(200),
  fieldOfStudy: text(200),
  major: text(200),
  year: text(60),
  start: text(40),
  end: text(40),
});
const listOf = <T extends z.ZodTypeAny>(item: T) =>
  z.preprocess((value) => (Array.isArray(value) ? value.filter((entry) => entry && typeof entry === "object") : []), z.array(item));

export type WorkdayJob = { title: string; company: string; location: string; from: string; to: string; current: boolean; description: string };
export type WorkdaySchool = { school: string; degree: string; field: string; from: string; to: string };
export type WorkdayHistory = { jobs: WorkdayJob[]; schools: WorkdaySchool[] };

const CURRENT = /^(present|current(ly)?|now|till date|to date|ongoing|today)$/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A date's year and month as one number for ordering ("May 2026" → 202605, "2025" → 202500); null when unreadable. */
function order(date: string): number | null {
  const iso = /^(\d{4})-(\d{1,2})/.exec(date);
  if (iso) return Number(iso[1]) * 100 + Number(iso[2]);
  const year = /\b(19|20)\d{2}\b/.exec(date);
  if (!year) return null;
  const month = MONTHS.findIndex((name) => new RegExp(`\\b${name}`, "i").test(date));
  const slash = /^(\d{1,2})\/\d{4}$/.exec(date);
  return Number(year[0]) * 100 + (month >= 0 ? month + 1 : slash ? Number(slash[1]) : 0);
}

/** "Aug 2021 – June 2025" → ["Aug 2021", "June 2025"]; one date stays one ("2026", "2026-06"). */
function range(text: string): [string, string] | null {
  const parts = text.split(/\s+(?:-|to)\s+|\s*[–—]\s*/i).map((part) => part.trim()).filter(Boolean);
  return parts.length === 2 ? [parts[0], parts[1]] : null;
}

/** Newest first by `key`, when every entry has a date; otherwise the resume's own order (newest first as a rule). */
function newestFirst<T>(items: T[], key: (item: T) => number | null) {
  const keys = items.map(key);
  if (keys.some((value) => value === null)) return items;
  return items.map((item, at) => ({ item, at })).sort((a, b) => keys[b.at]! - keys[a.at]! || a.at - b.at).map(({ item }) => item);
}

/** The subject of a degree: "Bachelor of Technology in Computer Science" → "Computer Science", "B.Sc (Physics)" → "Physics". */
export function fieldOf(degree: string) {
  const inWord = /\s(?:in|majoring in)\s+(.+)$/i.exec(degree);
  if (inWord) return inWord[1].trim();
  const bracket = /\(([^)]+)\)\s*$/.exec(degree);
  return bracket ? bracket[1].trim() : "";
}

const DEGREES: Array<[string, string]> = [
  ["B.Tech", "Bachelor of Technology"],
  ["B.E", "Bachelor of Engineering"],
  ["B.Sc", "Bachelor of Science"],
  ["B.Com", "Bachelor of Commerce"],
  ["B.A", "Bachelor of Arts"],
  ["BCA", "Bachelor of Computer Applications"],
  ["BBA", "Bachelor of Business Administration"],
  ["M.Tech", "Master of Technology"],
  ["M.E", "Master of Engineering"],
  ["M.Sc", "Master of Science"],
  ["M.Com", "Master of Commerce"],
  ["M.A", "Master of Arts"],
  ["MCA", "Master of Computer Applications"],
  ["MBA", "Master of Business Administration"],
];
const compact = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * A Degree list's entry naming this degree, short or long ("Bachelor of Technology in CSE" takes "B.Tech" or
 * "B.E./B.Tech"; "B.Tech in ECE" takes "Bachelor of Technology"). Undefined when the list names neither.
 */
export function degreeEntry(options: string[], degree: string) {
  const short = compact(degree.split(/\s(?:in|majoring in)\s|\(|,/i)[0]);
  const names = DEGREES.filter(([abbr, long]) => compact(abbr) === short || compact(degree).startsWith(compact(long))).flatMap(([abbr, long]) => [abbr, long]);
  return options.find((option) => option.split(/[/,]/).some((part) => names.some((name) => compact(part) === compact(name))));
}

/** The level a Degree list names ("Bachelor's Degree", "Master's"), from the degree as the resume writes it. */
export function degreeLevel(degree: string) {
  if (/\b(ph\.?\s?d|doctor(ate)?)\b/i.test(degree)) return "Doctorate";
  if (/\bmaster|\bm\.?\s?(tech|e|sc|s|a|com|ca|ba)\b|\bmba\b|\bpost[- ]?graduate/i.test(degree)) return "Master";
  if (/\bbachelor|\bb\.?\s?(tech|e|sc|s|a|com|ca|ba|arch|pharm)\b|\bundergraduate/i.test(degree)) return "Bachelor";
  if (/\bdiploma\b/i.test(degree)) return "Diploma";
  if (/\b(12th|hsc|higher secondary|intermediate|high school|10th|ssc|secondary)\b/i.test(degree)) return "High School";
  return "";
}

export function workdayHistory(profile: { experience: unknown; education: unknown }, cap = HISTORY_CAP): WorkdayHistory {
  const jobs = listOf(jobSchema)
    .parse(profile.experience)
    .filter((job) => job.title || job.company)
    .map((job) => {
      const current = CURRENT.test(job.end);
      return { title: job.title, company: job.company, location: job.location, from: job.start, to: current ? "" : job.end, current, description: job.summary };
    });
  const schools = listOf(schoolSchema)
    .parse(profile.education)
    .filter((school) => school.school)
    .map((school) => {
      // A year field may hold the whole span ("Aug 2021 – June 2025"); alone it is the year the degree ends.
      const span = range(school.year);
      return {
        school: school.school,
        degree: school.degree,
        field: school.field || school.fieldOfStudy || school.major || fieldOf(school.degree),
        from: school.start || span?.[0] || "",
        to: school.end || span?.[1] || (span ? "" : school.year),
      };
    });
  return {
    jobs: newestFirst(jobs, (job) => {
      // A job held now goes first.
      const from = order(job.from);
      return from === null ? null : from + (job.current ? 1_000_000 : 0);
    }).slice(0, cap),
    schools: newestFirst(schools, (school) => order(school.to) ?? order(school.from)).slice(0, cap),
  };
}
