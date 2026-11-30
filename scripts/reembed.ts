// After an embedding-model switch (30 Nov 2026: OpenAI → Vertex gemini-embedding-001, owner: "we don't want to use
// OpenAI at all now"): vectors of two models cannot be compared, so this clears every job vector and makes the open
// jobs' again with the current model (lib/llm.ts embeddingModel), India first; then the real profiles' resume vectors
// and every user's saved-answer vectors. Resumes and answers would also renew themselves on first use (their hash names
// the model); this only does it now. Dry run by default (counts only).
//   npx tsx scripts/reembed.ts [--write] [--skip-clear] [--minutes 90]
import { db } from "../src/lib/db";
import { embeddingModel, embeddingProvider } from "../src/lib/llm";
import { ensureEmbeddings } from "../src/modules/answers";
import { embedPendingJobs, profileVector } from "../src/modules/jobs/semantic";

function arg(name: string) {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
}

async function main() {
  const write = process.argv.includes("--write");
  const minutes = Number(arg("--minutes") ?? 90);
  const [jobs] = await db.$queryRaw<Array<{ vectors: number; open: number }>>`
    SELECT count(*) FILTER (WHERE embedding IS NOT NULL)::int AS vectors,
           count(*) FILTER (WHERE "closedAt" IS NULL AND source <> 'mock')::int AS open
    FROM "Job"`;
  console.log(`model ${embeddingModel()} (${embeddingProvider()}): ${jobs.vectors} job vectors now, ${jobs.open} open jobs to embed`);
  if (!write) {
    console.log("dry run: pass --write to clear the vectors and make them again");
    return;
  }

  if (!process.argv.includes("--skip-clear")) {
    const cleared = await db.$executeRaw`UPDATE "Job" SET embedding = NULL WHERE embedding IS NOT NULL`;
    const profiles = await db.$executeRaw`UPDATE "Profile" SET embedding = NULL, "embeddedFrom" = NULL WHERE embedding IS NOT NULL`;
    const answers = await db.$executeRaw`UPDATE "Answer" SET embedding = NULL, "embeddedHash" = NULL WHERE embedding IS NOT NULL`;
    console.log(`cleared: ${cleared} job, ${profiles} profile, ${answers} answer vectors`);
  }

  // Real profiles first: one call each, and the feed needs them before the jobs' closeness counts.
  const people = await db.profile.findMany({ where: { isTest: false }, select: { id: true, userId: true, currentTitle: true, yearsExperience: true, skills: true, experience: true, education: true, embeddedFrom: true } });
  let resumes = 0;
  for (const person of people) if (await profileVector(person)) resumes += 1;
  console.log(`resumes: ${resumes} of ${people.length} embedded`);

  const deadline = Date.now() + minutes * 60_000;
  let total = 0;
  for (;;) {
    const done = await embedPendingJobs(2000, deadline);
    total += done;
    const [left] = await db.$queryRaw<Array<{ n: number; india: number }>>`
      SELECT count(*)::int AS n, count(*) FILTER (WHERE eligibility IN ('india', 'remote_india'))::int AS india
      FROM "Job" WHERE embedding IS NULL AND "closedAt" IS NULL AND source <> 'mock'`;
    console.log(`jobs: ${total} embedded, ${left.n} left (${left.india} India)`);
    if (done === 0 || left.n === 0 || Date.now() >= deadline) break;
  }

  const users = await db.answer.findMany({ distinct: ["userId"], select: { userId: true } });
  let answered = 0;
  for (const user of users) answered += await ensureEmbeddings(user.userId);
  console.log(`answers: ${answered} embedded for ${users.length} users`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
