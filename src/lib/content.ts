import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// Blog posts and the legal pages are Markdown files in content/ (owner, 7 Dec: "we can just write blog posts in md").
// They are site copy, not user data, so the "no data in local files" rule does not cover them (ARCHITECTURE 6.27).
// A post is content/blog/<slug>.md with a small header:
//   ---
//   title: What to put for expected CTC
//   description: One or two sentences for the list and for search results.
//   date: 2026-12-07
//   topic: Applying
//   cover: Expected CTC        (optional: the two or three words drawn large on the cover)
//   draft: true                (optional: kept out of the site)
//   ---
// The pages that read these are static (built once), so the files are read at build time only.

export type Post = { slug: string; title: string; description: string; date: Date; topic: string; cover: string; minutes: number; body: string };

const ROOT = path.join(process.cwd(), "content");

/** The header's `key: value` lines and the text after it. A file without a header is all body. */
export function splitHeader(text: string): { meta: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at > 0) meta[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim().replace(/^"(.*)"$/, "$1");
  }
  return { meta, body: text.slice(match[0].length) };
}

function readPost(file: string): Post | null {
  const { meta, body } = splitHeader(readFileSync(path.join(ROOT, "blog", file), "utf8"));
  const date = new Date(meta.date ?? "");
  if (!meta.title || Number.isNaN(date.getTime()) || meta.draft === "true") return null;
  const words = body.split(/\s+/).filter(Boolean).length;
  return {
    slug: file.replace(/\.md$/, ""),
    title: meta.title,
    description: meta.description ?? "",
    date,
    topic: meta.topic ?? "Applying",
    cover: meta.cover ?? meta.title,
    minutes: Math.max(1, Math.round(words / 220)),
    body,
  };
}

/** Every published post, newest first. */
export function allPosts(): Post[] {
  const dir = path.join(ROOT, "blog");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => /^[a-z0-9-]+\.md$/.test(file))
    .map(readPost)
    .filter((post): post is Post => post !== null)
    .sort((a, b) => b.date.getTime() - a.date.getTime());
}

export function postBySlug(slug: string): Post | null {
  return allPosts().find((post) => post.slug === slug) ?? null;
}

/** content/legal/<name>.md: its title, the date it was last changed and its text. */
export function legalPage(name: "privacy" | "terms"): { title: string; updated: string; body: string } {
  const { meta, body } = splitHeader(readFileSync(path.join(ROOT, "legal", `${name}.md`), "utf8"));
  return { title: meta.title ?? name, updated: meta.updated ?? "", body };
}

/** "7 Dec 2026". */
export function dateLabel(date: Date) {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
