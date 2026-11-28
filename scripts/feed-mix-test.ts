// A feed mixed across boards (src/modules/jobs/mix.ts): boards alternate among near-equal cards, relevance order is kept
// beyond the spread, nothing is lost. Pure: no network, no database. npx tsx scripts/feed-mix-test.ts
import { MIX_SPREAD, mixBoards } from "../src/modules/jobs/mix";

let failed = 0;
function ok(name: string, pass: boolean, detail = "") {
  if (!pass) failed += 1;
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}
const card = (id: string, source: string, rank: number) => ({ id, source, rank });
const ids = (cards: Array<{ id: string }>) => cards.map((c) => c.id).join(",");
const longestRun = (cards: Array<{ source: string }>) => {
  let best = 0;
  let run = 0;
  cards.forEach((c, i) => {
    run = i > 0 && cards[i - 1].source === c.source ? run + 1 : 1;
    best = Math.max(best, run);
  });
  return best;
};

// 1. What the feed did: equal scores arrive grouped by board (id order = ingest order).
const grouped = [card("g1", "greenhouse", 60), card("g2", "greenhouse", 60), card("g3", "greenhouse", 60), card("a1", "ashby", 60), card("a2", "ashby", 60), card("a3", "ashby", 60), card("k1", "keka", 60), card("k2", "keka", 60)];
const mixed = mixBoards(grouped);
ok("equal-ranked cards of three boards alternate (no two of one board in a row)", longestRun(mixed) === 1, ids(mixed));
ok("each board's own order is kept", ids(mixed.filter((c) => c.source === "greenhouse")) === "g1,g2,g3" && ids(mixed.filter((c) => c.source === "ashby")) === "a1,a2,a3");
ok("nothing is lost or repeated", mixed.length === grouped.length && new Set(mixed.map((c) => c.id)).size === grouped.length);

// 2. Relevance: a card more than the spread below is never taken ahead of better ones.
const tiered = [card("w1", "workday", 80), card("w2", "workday", 79), card("w3", "workday", 78), card("k1", "keka", 50)];
ok(`a card ${80 - 50} points below stays behind better ones (spread ${MIX_SPREAD})`, ids(mixBoards(tiered)) === "w1,w2,w3,k1", ids(mixBoards(tiered)));
const near = [card("w1", "workday", 62), card("w2", "workday", 61), card("k1", "keka", 59), card("w3", "workday", 58)];
ok("a card within the spread is taken ahead of a second of the same board", ids(mixBoards(near)) === "w1,k1,w2,w3", ids(mixBoards(near)));

// 3. One board only, or one card: unchanged.
const single = [card("a", "ashby", 70), card("b", "ashby", 65), card("c", "ashby", 60)];
ok("a single board keeps its order", ids(mixBoards(single)) === "a,b,c");
ok("empty and one-card lists are unchanged", mixBoards([]).length === 0 && ids(mixBoards([card("x", "ashby", 1)])) === "x");

// 4. Deterministic, and the input is left alone.
const copy = grouped.map((c) => ({ ...c }));
ok("the same input gives the same order", ids(mixBoards(grouped)) === ids(mixBoards(grouped)));
mixBoards(copy);
ok("the input list is not changed", ids(copy) === ids(grouped));

// 5. Nitin's real shape (27 Nov): 14 Workday among 6 others at close scores: the others are spread, not left to the end.
const nitin = [
  card("1", "workable", 61), card("2", "workday", 59), card("3", "workday", 54), card("4", "workday", 56), card("5", "workday", 55), card("6", "workday", 55),
  card("7", "keka", 54), card("8", "workday", 54), card("9", "workday", 51), card("10", "zohorecruit", 50), card("11", "workday", 49), card("12", "smartrecruiters", 49),
].sort((a, b) => b.rank - a.rank);
const nm = mixBoards(nitin);
const firstOther = nm.findIndex((c) => c.source !== "workday" && c.source !== nm[0].source);
ok("a minority board shows up early among near-equal Workday cards", firstOther > -1 && firstOther <= 2, nm.map((c) => c.source.slice(0, 4)).join(" "));

console.log(failed === 0 ? "PASS feed-mix-test" : `FAIL feed-mix-test (${failed})`);
process.exit(failed === 0 ? 0 : 1);
