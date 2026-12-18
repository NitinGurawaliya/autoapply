// Site copies of board jobs (owner, 18 Dec: "route to our boards"). Before 15 Dec a Naukri or Hirist job that the site
// sends to Greenhouse, Keka, Lever or Ashby was stored as the site's own job with `applyVia`, which the agent refuses
// (gate.ts and runner.ts board_not_supported), so the swipe never applied. This adds the board each one names, as the
// imports now do (modules/jobs/outsideBoards.ts), so the hourly ingest reads the job from the board, then closes the copy.
//   node --env-file=<worker env> node_modules/tsx/dist/cli.mjs scripts/route-board-copies.ts            # dry run
//   node --env-file=<worker env> node_modules/tsx/dist/cli.mjs scripts/route-board-copies.ts --write    # production data
import { db } from "../src/lib/db";
import { addOutsideBoards, outsideBoardOfLink, type OutsideBoard } from "../src/modules/jobs/outsideBoards";

async function main() {
  const write = process.argv.includes("--write");
  const copies = await db.job.findMany({ where: { applyVia: { not: null }, closedAt: null }, select: { id: true, source: true, applyVia: true, applyUrl: true, company: { select: { name: true } } } });
  const found: Array<OutsideBoard & { name: string }> = [];
  const notOurs: Record<string, number> = {};
  for (const copy of copies) {
    const board = outsideBoardOfLink(copy.applyUrl);
    if (board) found.push({ ...board, name: copy.company.name });
    else notOurs[copy.applyVia ?? "?"] = (notOurs[copy.applyVia ?? "?"] ?? 0) + 1;
  }
  console.log(`${write ? "WRITE" : "DRY RUN"}: ${copies.length} open site copies with applyVia; ${found.length} on a board we apply on; not ours: ${JSON.stringify(notOurs)}`);
  const run = await addOutsideBoards(found, { write, from: "list:site-copies", addedBy: "site-copies", log: (line) => console.log(`  ${line}`) });
  console.log(`boards: ${JSON.stringify(run)}`);
  if (!write) return;
  // Every copy is closed, ours or not: the agent applies to none of them from the site.
  const closed = await db.job.updateMany({ where: { id: { in: copies.map((copy) => copy.id) } }, data: { closedAt: new Date() } });
  console.log(`closed ${closed.count} copies`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
