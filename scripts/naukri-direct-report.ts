// K28 (docs/naukri/TDD.md 13.21): the weekly tally of Naukri's direct apply. Of the Naukri applies the direct path
// tried in the last N days, how many went out directly and how many fell back to the browser, by reason (the fallback
// event's data.fallback), with what became of each and a few application ids to read. The aim is every apply direct:
// each week, take the largest reason, read its applications' events (npx tsx scripts/naukri-direct-report.ts --app <id>),
// fix the direct path, and the reason shrinks. Reads only; prints ids, codes and Naukri's reply shapes, never answers,
// names, numbers or cookies. npx tsx scripts/naukri-direct-report.ts [--days 7] [--app <applicationId>] [--site hirist]
// --site hirist: the same tally for Hirist's direct apply (H3, docs/hirist/TDD.md 13.4).
import { db } from "../src/lib/db";

function arg(name: string) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

const SITE = arg("--site") === "hirist" ? "hirist" : "naukri";
const LABEL = SITE === "hirist" ? "Hirist" : "Naukri";
const PATH = `${SITE}_direct`;

type Row = { applicationId: string; type: string; message: string; data: { fallback?: string; ms?: number } | null; createdAt: Date; status: string };

async function oneApplication(id: string) {
  const events = await db.applicationEvent.findMany({ where: { applicationId: id }, orderBy: { createdAt: "asc" }, select: { type: true, message: true, rule: true, data: true, createdAt: true } });
  for (const event of events) {
    const data = event.data as { fallback?: string; path?: string } | null;
    const tag = data?.fallback ? ` [fallback ${data.fallback}]` : data?.path === PATH ? " [direct]" : "";
    console.log(`${event.createdAt.toISOString().slice(5, 19)} ${event.type}${event.rule ? `[${event.rule}]` : ""}: ${event.message.slice(0, 260)}${tag}`);
  }
}

async function main() {
  const app = arg("--app");
  if (app) return oneApplication(app);
  const days = Math.max(1, Number(arg("--days") ?? 7) || 7);
  const since = new Date(Date.now() - days * 24 * 3600_000);
  // Every direct-path event in the window: the evidence line of a direct send (data.path, data.ms) or a fallback.
  const rows = await db.$queryRaw<Row[]>`
    select e."applicationId", e.type, e.message, e.data, e."createdAt", a.status
    from "ApplicationEvent" e join "Application" a on a.id = e."applicationId"
    where e."createdAt" >= ${since} and e.type = 'diagnostic' and e.data->>'path' = ${PATH}
    order by e."createdAt" asc`;
  // An application's outcome is its last direct-path event: a run that fell back and a later retry that went direct is direct.
  const last = new Map<string, Row>();
  for (const row of rows) last.set(row.applicationId, row);
  const direct: Row[] = [];
  const byReason = new Map<string, Row[]>();
  for (const row of last.values()) {
    const reason = row.data?.fallback;
    if (!reason) direct.push(row);
    else byReason.set(reason, [...(byReason.get(reason) ?? []), row]);
  }
  const fellBack = [...byReason.values()].reduce((sum, list) => sum + list.length, 0);
  const tried = direct.length + fellBack;
  const notTried = await db.$queryRaw<{ n: bigint }[]>`
    select count(distinct a.id) n from "Application" a join "Job" j on j.id = a."jobId"
    where j.source = ${SITE} and a."submittedAt" >= ${since}
      and not exists (select 1 from "ApplicationEvent" e where e."applicationId" = a.id and e.data->>'path' = ${PATH})`;
  const pct = (n: number) => (tried ? `${Math.round((100 * n) / tried)}%` : "-");
  const seconds = direct.map((row) => (row.data?.ms ?? 0) / 1000).sort((a, b) => a - b);
  const median = seconds.length ? seconds[Math.floor(seconds.length / 2)].toFixed(1) : "-";
  console.log(`${LABEL} direct apply, last ${days} day(s): ${tried} tried directly`);
  console.log(`  direct   ${String(direct.length).padStart(4)}  ${pct(direct.length).padStart(4)}  median ${median} s`);
  console.log(`  browser  ${String(fellBack).padStart(4)}  ${pct(fellBack).padStart(4)}  by reason, largest first:`);
  for (const [reason, list] of [...byReason.entries()].sort((a, b) => b[1].length - a[1].length)) {
    const outcomes = new Map<string, number>();
    for (const row of list) outcomes.set(row.status, (outcomes.get(row.status) ?? 0) + 1);
    console.log(`    ${reason.padEnd(20)} ${String(list.length).padStart(4)}  then ${[...outcomes.entries()].map(([status, n]) => `${status} ${n}`).join(", ")}`);
    for (const row of list.slice(-3)) console.log(`      ${row.applicationId}  ${row.message.replace(/^(Naukri|Hirist) direct: /, "").slice(0, 150)}`);
  }
  console.log(`  not tried directly (switch off, or before it): ${Number(notTried[0]?.n ?? 0)} sent`);
  console.log(tried && fellBack / tried > 0.1 ? `ALARM browser fallbacks ${pct(fellBack)} (aim: under 10%)` : "OK");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
