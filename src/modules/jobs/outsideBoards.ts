/**
 * Outside apply links routed to the boards we apply on (owner, 18 Dec: "route to our boards"). A job a site lists but
 * sends elsewhere (Foundit's `redirectUrl`, a Naukri copy that "applies on Greenhouse") is not applied from that site:
 * the board it names is added as a company, so the hourly ingest reads that job, and the company's other jobs, from the
 * board itself, and the agent applies there like any board job. The same rule as jobsinblrIngest.ts outsideBoardOf.
 *
 * - Workday: the career site (`tenant.wdN/site`, our Workday company slug) is added unchecked, as jobsinblr's Workday
 *   import adds one (Workday refuses many reads from a server; the board ingest reads it through the stealthy Chrome).
 * - Any other board in APPLY_BOARDS: checked on the board's own API and added with one open India job of any age
 *   (verifySeeds, anyIndia), as scripts/discover-jobsinblr.ts does.
 * - Anything else (LinkedIn, a careers page, a board we do not apply on): null, not ours.
 */
import { db } from "@/lib/db";
import { boardFromUrl, verifySeeds, type SeedSource } from "./boardSeeds";
import { workdayPostingOf } from "./jobsinblrWorkday";
import { APPLY_BOARDS } from "./pool";

export type OutsideBoard = { source: SeedSource; slug: string };

/** The board an outside apply link names, when it is one we apply on, or null. Pure. */
export function outsideBoardOfLink(link: string, applyBoards: readonly string[] = APPLY_BOARDS): OutsideBoard | null {
  if (applyBoards.includes("workday")) {
    const posting = workdayPostingOf(link);
    if (posting) return { source: "workday", slug: posting.slug };
  }
  const board = boardFromUrl(link);
  return board && board.source !== "workday" && applyBoards.includes(board.source) ? board : null;
}

export type OutsideRun = { found: Record<string, number>; added: number; workdaySitesAdded: number };

/**
 * Adds the boards found (`name`: the company's name, for a Workday site we add unchecked). `from` is the list the
 * discovery records ("list:foundit"); without `write` it only counts what would pass.
 */
export async function addOutsideBoards(found: Array<OutsideBoard & { name: string }>, options: { write: boolean; from: string; addedBy: string; log?: (line: string) => void }): Promise<OutsideRun> {
  const log = options.log ?? (() => undefined);
  const bySource = new Map<SeedSource, Map<string, string>>();
  for (const item of found) {
    const slugs = bySource.get(item.source) ?? new Map<string, string>();
    if (!slugs.has(item.slug)) slugs.set(item.slug, item.name);
    bySource.set(item.source, slugs);
  }
  const run: OutsideRun = { found: Object.fromEntries([...bySource].map(([source, slugs]) => [source, slugs.size])), added: 0, workdaySitesAdded: 0 };
  for (const [source, slugs] of bySource) {
    if (source === "workday") {
      const known = new Set((await db.company.findMany({ where: { source: "workday", slug: { in: [...slugs.keys()] } }, select: { slug: true } })).map((row) => row.slug.toLowerCase()));
      const fresh = [...slugs].filter(([slug, name]) => !known.has(slug.toLowerCase()) && name);
      if (options.write) {
        for (const [slug, name] of fresh) await db.company.upsert({ where: { source_slug: { source: "workday", slug } }, create: { source: "workday", slug, name, addedBy: options.addedBy }, update: {}, select: { id: true } });
      }
      run.workdaySitesAdded += fresh.length;
      log(`outside workday: ${slugs.size} career sites, ${fresh.length} new${options.write ? " (added)" : ""}`);
      continue;
    }
    const result = await verifySeeds(source, [...slugs.keys()], { limit: 5000, write: options.write, from: options.from, anyIndia: true, log, lanes: source === "workable" ? 1 : undefined }).catch((error: unknown) => {
      log(`outside ${source}: failed (${error instanceof Error ? error.message.slice(0, 160) : "error"})`);
      return null;
    });
    run.added += result ? (options.write ? result.added : result.passing) : 0;
  }
  return run;
}
