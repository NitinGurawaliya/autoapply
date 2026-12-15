// F6 (docs/foundit/TASKS.md#f6): ONE real Foundit apply on the owner's account, for a job the owner named in chat.
//
// node --env-file=<the screen worker's env file> node_modules/tsx/dist/cli.mjs scripts/foundit-live-apply.ts --email you@example.com --job <file.json>
//   <file.json>: { id, title, company, location, url, description, postedAt } of one Foundit job (its search row). Stores
//   the job (source foundit, its company inactive), records the owner's right swipe through swipeRight (the swipe-time
//   rules run) WITHOUT queueing it, so no worker on older code takes it, then runs the real runner here: start and submit
//   rules, the submit_attempt event, Foundit's own Apply through the user's proxy (sites/founditDirect.ts), Foundit's reply
//   as the evidence. Prints the outcome and the events (types and messages; no personal data).
process.env.ENABLE_FOUNDIT = "1";
process.env.ENABLE_FOUNDIT_APPLY = "1";

import { readFileSync } from "node:fs";

function arg(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : undefined;
}

type Row = { id: number | string; title: string; company: string; location: string; url: string; description?: string; postedAt?: string };

async function main() {
  const email = arg("email");
  const file = arg("job");
  if (!email || !file) throw new Error("usage: --email <user's email> --job <job.json>");
  const row = JSON.parse(readFileSync(file, "utf8")) as Row;
  const externalId = String(row.id);
  if (!/^\d{5,12}$/.test(externalId) || !row.title || !row.company || !row.url) throw new Error("the job file needs id, title, company, url");
  const applyUrl = new URL(row.url, "https://www.foundit.in").toString();
  if (!/^https:\/\/www\.foundit\.in\//.test(applyUrl)) throw new Error("not a Foundit job address");

  const { db } = await import("../src/lib/db");
  const { swipeRight } = await import("../src/modules/apply/lifecycle");
  const { runApplication } = await import("../src/modules/apply/runner");
  const user = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) throw new Error("no such user");
  const slug = `foundit-${row.company.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "company"}`;
  const company = await db.company.upsert({ where: { source_slug: { source: "foundit", slug } }, create: { slug, name: row.company, source: "foundit", active: false }, update: {} });
  const { tagPosting } = await import("../src/modules/jobs/tagging");
  const { classifyTitle } = await import("../src/modules/jobs/functions");
  const { jobSkills } = await import("../src/modules/jobs/skills");
  const now = new Date();
  const description = row.description ?? row.title;
  // The fields ingestion gives every job (jobs/ingest.ts), so the swipe scores this one as the feed would.
  const tags = tagPosting({ title: row.title, location: row.location || "India", description, isRemote: /remote/i.test(row.location) });
  const kind = classifyTitle(row.title);
  const fields = { title: row.title, location: row.location || "India", country: tags.country, remoteType: tags.remoteType, experienceMin: tags.experienceMin, eligibility: tags.eligibility, function: kind.function, track: kind.track, seniority: kind.seniority, skills: jobSkills(row.title, description), description, applyUrl };
  const job = await db.job.upsert({
    where: { source_externalId: { source: "foundit", externalId } },
    create: { companyId: company.id, source: "foundit", externalId, ...fields, postedAt: row.postedAt ? new Date(row.postedAt) : now, fetchedAt: now, raw: {} },
    update: fields,
  });
  // The vector comes from the ingest worker's own embedding run (jobs/semantic.ts embedPendingJobs), in the same space as
  // the profile's; without it the swipe scores the job lower than the feed would.
  const [vector] = await db.$queryRaw<Array<{ has: boolean }>>`SELECT embedding IS NOT NULL AS has FROM "Job" WHERE id = ${job.id}`;
  if (!vector?.has) throw new Error("the job has no vector yet: the ingest worker embeds it on its next run; run this again then");
  console.log(`job ${job.id} (foundit ${externalId}): ${row.title} at ${row.company}; ${tags.eligibility}, ${kind.track ?? "no track"}, ${fields.skills.length} skills`);
  const swiped = await swipeRight(user.id, job.id, async () => "here");
  if (!swiped.ok) throw new Error(`the swipe was refused: ${swiped.reason}${"rule" in swiped && swiped.rule ? ` (${swiped.rule})` : ""}`);
  console.log(`application ${swiped.applicationId}: running here`);
  await runApplication(swiped.applicationId);
  const done = await db.application.findUniqueOrThrow({ where: { id: swiped.applicationId } });
  const events = await db.applicationEvent.findMany({ where: { applicationId: done.id }, orderBy: { createdAt: "asc" }, select: { type: true, rule: true, message: true } });
  for (const event of events) console.log(`  ${event.type}${event.rule ? ` [${event.rule}]` : ""}: ${event.message.slice(0, 220)}`);
  console.log(`outcome: ${done.status}${done.error ? ` (${done.error.slice(0, 200)})` : ""}`);
  await db.$disconnect();
}

main().catch((error) => {
  console.error(`FAIL foundit-live-apply: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
