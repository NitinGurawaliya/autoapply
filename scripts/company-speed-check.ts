// C2 (docs/companies/TDD.md 3.3, 6): how fast the company pages answer. Signed out, the warm first byte of a few company
// pages (the third request of each, so the cache is warm); signed in, a test user's page must arrive without waiting on
// the model (whole response under the match budget plus the reads). The test user is deleted at the end.
//   npx tsx scripts/company-speed-check.ts                 (BASE=http://localhost:3000)
//   BASE=https://autoapply-u74v.vercel.app npx tsx scripts/company-speed-check.ts --out-only
import { randomBytes } from "node:crypto";
import { db } from "../src/lib/db";

const BASE = process.env.BASE ?? "http://localhost:3000";
const SLUGS = ["infosys", "accenture", "razorpay", "capgemini-3"];
const LIMIT_MS = Number(process.env.LIMIT_MS ?? 400);

async function time(path: string, cookie?: string) {
  const started = performance.now();
  const response = await fetch(`${BASE}${path}`, { headers: { "user-agent": "company-speed-check", ...(cookie ? { cookie } : {}) } });
  const reader = response.body!.getReader();
  const first = await reader.read();
  const firstByte = performance.now() - started;
  let done = first.done;
  while (!done) done = (await reader.read()).done;
  return { status: response.status, firstByte: Math.round(firstByte), whole: Math.round(performance.now() - started) };
}

async function main() {
  let failed = false;
  const outs: number[] = [];
  for (const slug of SLUGS) {
    const runs = [await time(`/companies/${slug}`), await time(`/companies/${slug}`), await time(`/companies/${slug}`)];
    const warm = runs[2]!;
    outs.push(warm.firstByte);
    console.log(`signed out /companies/${slug}: ${runs.map((run) => `${run.status} ${run.firstByte}ms`).join(", ")}`);
    if (warm.status !== 200) failed = true;
  }
  const median = [...outs].sort((a, b) => a - b)[Math.floor(outs.length / 2)]!;
  console.log(`signed out warm first byte, median ${median} ms (limit ${LIMIT_MS})`);
  if (median > LIMIT_MS) failed = true;

  if (!process.argv.includes("--out-only")) {
    const stamp = Date.now().toString(36);
    const user = await db.user.create({ data: { email: `speed-${stamp}@wingman.local`, name: "Speed Check" } });
    try {
      await db.profile.create({
        data: {
          userId: user.id, isTest: true, resumeKey: `resumes/${user.id}/resume.pdf`, resumeText: "Java developer, 5 years, Spring Boot and microservices.",
          fullName: "Speed Check", email: user.email, currentTitle: "Java Developer", yearsExperience: 5,
          skills: ["Java", "Spring Boot", "Microservices", "REST"], experience: [], education: [], rawJson: {},
        },
      });
      const session = randomBytes(16).toString("hex");
      await db.session.create({ data: { sessionToken: session, userId: user.id, expires: new Date(Date.now() + 600_000) } });
      const cookie = `authjs.session-token=${session}`;
      const first = await time("/companies/infosys", cookie);
      console.log(`signed in /companies/infosys, first visit: ${first.status}, first byte ${first.firstByte} ms, whole ${first.whole} ms`);
      // The model's judgements once took 14-42 s in the request; the budget for the cached ones is 8 s in development.
      if (first.status !== 200 || first.whole > 12_000) failed = true;
    } finally {
      await db.user.deleteMany({ where: { id: user.id } });
    }
  }
  console.log(failed ? "FAIL company-speed-check" : "PASS company-speed-check");
  if (failed) process.exitCode = 1;
}

main().finally(() => db.$disconnect());
