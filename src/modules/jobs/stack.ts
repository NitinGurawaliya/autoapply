/**
 * The exact-stack gate (owner, 4 Dec: "for naukri we show the exact jobs for the user, not nearby"). Naukri's searches
 * by field ("full stack developer") bring every stack of the field: a MERN and Next.js candidate was shown Java, .NET
 * and Spring Boot jobs (22 of their last 25 Naukri skips). A posting is off-stack when its title names a stack the
 * candidate does not show ("Java Full Stack Developer", ".NET Developer", "Angular Developer"), or when the backend
 * stacks its required skills name are all ones the candidate does not show (Java and Spring Boot for a Python and Node
 * candidate). A posting that names no stack passes: missing a term is acceptable, inventing one is not (skills.ts).
 * Pure: the feed (match.ts scoreFeed) applies it to STACK_GATED_SOURCES.
 */

/** The boards whose cards pass this gate: Naukri's searches are by phrase, so they bring other stacks. */
export const STACK_GATED_SOURCES: ReadonlySet<string> = new Set(["naukri"]);

/** Server-side language stacks and platforms, by the vocabulary names (skills.ts TECH_VOCAB) that make them. */
const BACKEND: Record<string, readonly string[]> = {
  java: ["Java", "Spring Boot", "Spring", "Hibernate"],
  dotnet: [".NET", "ASP.NET", "C#"],
  python: ["Python", "Django", "Flask", "FastAPI"],
  node: ["Node.js", "Express", "NestJS"],
  php: ["PHP", "Laravel", "WordPress"],
  ruby: ["Ruby", "Ruby on Rails"],
  go: ["Go"],
  cpp: ["C++", "Embedded C"],
  scala: ["Scala"],
  rust: ["Rust"],
  elixir: ["Elixir"],
  salesforce: ["Salesforce", "Salesforce Commerce Cloud"],
  sap: ["SAP"],
  servicenow: ["ServiceNow"],
};

/**
 * Stacks a title names, and the candidate skills that cover each: "Java" but not "JavaScript", ".NET" and "C#", "Golang".
 * Frontend frameworks count here too: an "Angular Developer" is not a React developer's job.
 */
const TITLE: ReadonlyArray<{ stack: string; pattern: RegExp; covered: readonly string[] }> = [
  { stack: "java", pattern: /\bjava\b(?!\s*script)|\bj2ee\b|\bspring\s*boot\b/i, covered: BACKEND.java },
  { stack: "dotnet", pattern: /\.net\b|\bdot\s*net\b|\bc#|\basp\.net\b/i, covered: BACKEND.dotnet },
  { stack: "php", pattern: /\bphp\b|\blaravel\b|\bwordpress\b/i, covered: BACKEND.php },
  { stack: "ruby", pattern: /\bruby\b|\brails\b/i, covered: BACKEND.ruby },
  { stack: "go", pattern: /\bgolang\b|\bgo (developer|engineer)\b/i, covered: BACKEND.go },
  { stack: "cpp", pattern: /\bc\+\+|\bembedded c\b/i, covered: BACKEND.cpp },
  { stack: "salesforce", pattern: /\bsalesforce\b|\bsfdc\b/i, covered: BACKEND.salesforce },
  { stack: "sap", pattern: /\bsap\b|\babap\b/i, covered: BACKEND.sap },
  { stack: "servicenow", pattern: /\bservicenow\b/i, covered: BACKEND.servicenow },
  { stack: "angular", pattern: /\bangular(js)?\b/i, covered: ["Angular"] },
  { stack: "vue", pattern: /\bvue(\.?js)?\b/i, covered: ["Vue.js", "Nuxt"] },
  { stack: "android", pattern: /\bandroid\b|\bkotlin\b/i, covered: ["Android", "Kotlin", "Jetpack Compose"] },
  { stack: "ios", pattern: /\bios\b|\bswift\b/i, covered: ["iOS", "Swift", "SwiftUI", "Objective-C"] },
  { stack: "flutter", pattern: /\bflutter\b/i, covered: ["Flutter", "Dart"] },
];

const BACKEND_OF = new Map<string, string>(Object.entries(BACKEND).flatMap(([stack, names]) => names.map((name) => [name, stack] as const)));

/** The backend stacks a list of vocabulary skills names. */
export function backendStacks(skills: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const skill of skills) {
    const stack = BACKEND_OF.get(skill);
    if (stack) out.add(stack);
  }
  return out;
}

/**
 * Why a posting is off the candidate's stack, or null when it is on it (or names no stack). `shows`: the candidate's
 * skills with what they imply (skills.ts candidateShows). The model's required skills when the posting has them, else
 * every skill it names.
 */
export function offStack(job: { title: string; skills: string[]; skillsRequired: string[] }, shows: ReadonlySet<string>): string | null {
  for (const rule of TITLE) {
    if (rule.pattern.test(job.title) && !rule.covered.some((name) => shows.has(name))) return `A ${rule.stack} role (from its title)`;
  }
  const asks = backendStacks(job.skillsRequired.length > 0 ? job.skillsRequired : job.skills);
  if (asks.size === 0) return null;
  const has = backendStacks(shows);
  if ([...asks].some((stack) => has.has(stack))) return null;
  return `Asks for ${[...asks].join(", ")}`;
}
