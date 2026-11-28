// A feed mixed across boards (owner, 28 Nov: "not first 5 jobs from one board, then 5 from another"). The cards arrive
// sorted by rank, and equal ranks used to fall back to database id order, which is ingest order, so one board's jobs
// sat together. Here, at each position, the cards within MIX_SPREAD rank points of the best one left are the candidates,
// and the one whose board was used longest ago goes next (a board not used yet goes first; ties keep rank order). So a
// run of one board only happens when no other board has a card of near-equal rank. Pure: no network, no database.

/** How many rank points below the best remaining card a card may be and still be taken ahead of it, for variety. */
export const MIX_SPREAD = 4;

export function mixBoards<T extends { source: string; rank: number }>(sorted: T[], spread = MIX_SPREAD): T[] {
  const remaining = [...sorted];
  const lastUsed = new Map<string, number>();
  const out: T[] = [];
  while (remaining.length > 0) {
    const floor = remaining[0].rank - spread;
    let pick = 0;
    let oldest = lastUsed.get(remaining[0].source) ?? -1;
    for (let index = 1; index < remaining.length && remaining[index].rank >= floor; index += 1) {
      const used = lastUsed.get(remaining[index].source) ?? -1;
      if (used < oldest) {
        oldest = used;
        pick = index;
      }
    }
    const [card] = remaining.splice(pick, 1);
    lastUsed.set(card.source, out.length);
    out.push(card);
  }
  return out;
}
