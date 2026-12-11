// The search pages over HTTP (src/app/search, docs/search/TDD.md 4.2 and 4.4, Q5): signed out a preview without Naukri
// listings, signed in every listing with the match and Apply from a result. Throwaway employer, companies, jobs and a
// test user (names carry a stamp), deleted at the end. A right swipe of the test user's is blocked by the runner before
// any browser opens (test profiles apply on the mock form only). Start the app first, then:
//   BASE=http://localhost:3000 npx tsx scripts/search-pages-smoke.ts
import { randomBytes } from "node:crypto";
import { db } from "../src/lib/db";
import { DEFAULT_SEARCH } from "../src/lib/search-url";
import { APPLY_BOARDS } from "../src/modules/jobs/pool";
import { searchJobs } from "../src/modules/jobs/search";

const BASE = (process.env.BASE ?? "http://localhost:3000").replace(/\/$/, "");
let failed = 0;
function ok(name: string, pass: boolean, detail = "") {
  if (!pass) failed += 1;
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}
async function get(path: string, cookie = "") {
  const response = await fetch(`${BASE}${path}`, { headers: { "user-agent": "search-pages-smoke", ...(cookie ? { cookie } : {}) } });
  return { status: response.status, body: (await response.text()).replace(/<!-- -->/g, "") };
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const stamp = Date.now();
  const token = `qzp${stamp}`;
  const now = new Date();
  const ids = { employer: "", companies: [] as string[], jobs: [] as string[], user: "" };
  try {
    const employer = await db.employer.create({ data: { slug: `qzp-${stamp}`, name: `Qzp Employer ${stamp}`, nameKey: `qzp${stamp}` } });
    ids.employer = employer.id;
    const company = async (source: string) => {
      const row = await db.company.create({ data: { source, slug: `qzp-${source}-${stamp}`, name: `Qzp ${source} ${stamp}`, active: false, employerId: employer.id, lastFetchedAt: now } });
      ids.companies.push(row.id);
      return row;
    };
    const job = async (companyId: string, source: string, title: string) => {
      const row = await db.job.create({
        data: {
          source, externalId: `${token}-${source}`, companyId, title, location: "Bengaluru", country: "IN", remoteType: "onsite",
          description: `${token} Python developer building APIs with Django.`, applyUrl: `https://${source}.example.com/${token}`,
          postedAt: now, fetchedAt: now, eligibility: "india", skills: ["Python", "Django"], experienceMin: 3, raw: {},
        },
      });
      ids.jobs.push(row.id);
      return row;
    };
    const greenhouse = await job((await company("greenhouse")).id, "greenhouse", `${token} Python Developer`);
    const naukri = await job((await company("naukri")).id, "naukri", `${token} Senior Python Developer`);
    await db.$executeRaw`UPDATE "Job" SET cities = ARRAY['bengaluru'], department = 'engineering' WHERE id = ANY(${ids.jobs}::text[])`;

    // Signed out: both counted, only the public one listed, the sign-in card after it.
    const out = await get(`/search?q=${token}`);
    ok("signed out: the page loads", out.status === 200, String(out.status));
    ok("signed out: both jobs counted", /2 open roles/.test(out.body));
    ok("signed out: the public job is listed", out.body.includes(greenhouse.title));
    ok("signed out: the Naukri job is not listed", !out.body.includes(naukri.title));
    ok("signed out: the sign-in card ends the list", out.body.includes("See all 2 jobs") && out.body.includes("Continue with Google"));

    // Signed in: a test user with a profile (isTest: the runner keeps it to the mock form).
    const user = await db.user.create({ data: { email: `${token}@wingman.local`, name: "Qzp Person" } });
    ids.user = user.id;
    await db.profile.create({
      data: {
        userId: user.id, isTest: true, resumeKey: `resumes/${user.id}/resume.pdf`, resumeText: "Python developer, 4 years, Django and REST APIs.",
        fullName: "Qzp Person", email: user.email, currentTitle: "Python Developer", yearsExperience: 4,
        skills: ["Python", "Django", "REST APIs", "PostgreSQL"], experience: [], education: [], rawJson: {},
      },
    });
    const session = randomBytes(16).toString("hex");
    await db.session.create({ data: { sessionToken: session, userId: user.id, expires: new Date(Date.now() + 600_000) } });
    const cookie = `authjs.session-token=${session}`;
    const inside = await get(`/search?q=${token}`, cookie);
    ok("signed in: the page loads", inside.status === 200, String(inside.status));
    ok("signed in: the top bar says Your feed", inside.body.includes("Your feed") && !/>Sign in</.test(inside.body));
    ok("signed in: the Naukri job is listed", inside.body.includes(naukri.title));
    ok("signed in: each job opens its page in the app", inside.body.includes(`/jobs/${naukri.id}`) && inside.body.includes(`/jobs/${greenhouse.id}`));
    ok("signed in: no sign-in card", !inside.body.includes("See all 2 jobs"));
    // The match, on real jobs (fixtures have no embedding to score): Naukri ones listed with their number.
    const real = await get(`/search?q=python+developer&city=bengaluru`, cookie);
    const listed = await searchJobs({ ...DEFAULT_SEARCH, q: "python developer", cities: ["bengaluru"] }, { userId: user.id });
    const naukriIds = listed.results.filter((row) => row.source === "naukri").map((row) => row.id);
    const scores = [...real.body.matchAll(/>(\d{1,3})<\/span><span class="type-meta text-muted-foreground">match</g)].map((m) => Number(m[1]));
    ok("signed in: real Naukri jobs are listed", naukriIds.length > 0 && naukriIds.every((id) => real.body.includes(`/jobs/${id}`)), `${naukriIds.length} of ${listed.results.length}`);
    ok("signed in: the match shows on the cards", scores.length >= 5, scores.join(", "));
    // Naukri not connected: where the agent applies on Naukri, its cards say to connect (linked to Account); where it
    // doesn't (the site's apply switched off), they say to apply on the posting. Never an Apply the agent would block.
    const naukriApplies = APPLY_BOARDS.includes("naukri");
    ok(
      `signed in, Naukri not connected: its cards say ${naukriApplies ? "to connect" : "to apply on the posting"}`,
      naukriApplies ? /href="\/account"[^>]*>Connect Naukri to apply</.test(real.body) : real.body.includes("Apply on the posting"),
    );

    // Company pages (Q7): Infosys's open jobs are all on Naukri: counted for everyone, listed only signed in.
    const naukriAtInfosys = await db.$queryRaw<Array<{ id: string }>>`
      SELECT j.id FROM "Job" j JOIN "Company" c ON c.id = j."companyId" JOIN "Employer" e ON e.id = c."employerId"
      WHERE e.slug = 'infosys' AND j."closedAt" IS NULL AND j.source = 'naukri' ORDER BY j."postedAt" DESC, j.id LIMIT 200`;
    const [infosysCount] = await db.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM "Job" j JOIN "Company" c ON c.id = j."companyId" JOIN "Employer" e ON e.id = c."employerId"
      WHERE e.slug = 'infosys' AND j."closedAt" IS NULL AND j.source = 'naukri'`;
    const shown = infosysCount.n.toLocaleString("en-IN");
    const companyOut = await get("/companies/infosys");
    ok("company, signed out: the page exists and counts its Naukri jobs", companyOut.status === 200 && companyOut.body.includes(`>${shown}<`), `${companyOut.status}, ${shown}`);
    ok("company, signed out: no Naukri job listed, the sign-in card instead", naukriAtInfosys.every((row) => !companyOut.body.includes(row.id)) && companyOut.body.includes("They are shown to people who sign in"));
    ok("company, signed out: a page of Naukri jobs only is not indexed", /<meta name="robots" content="noindex, follow"/.test(companyOut.body));
    const companyIn = await get("/companies/infosys", cookie);
    const listedIn = naukriAtInfosys.filter((row) => companyIn.body.includes(row.id)).length;
    ok("company, signed in: its Naukri jobs are listed", companyIn.status === 200 && listedIn >= 40 && !companyIn.body.includes("They are shown to people who sign in"), `${listedIn} of the newest ${naukriAtInfosys.length}`);

    // Apply from a result: the card's right swipe, as the feed sends it.
    const swipe = await fetch(`${BASE}/api/swipes`, { method: "POST", headers: { "Content-Type": "application/json", cookie }, body: JSON.stringify({ jobId: greenhouse.id, direction: "right" }) });
    const body = (await swipe.json().catch(() => ({}))) as { applicationId?: string; blocked?: string };
    ok("signed in: Apply from a result makes an application", Boolean(body.applicationId), `${swipe.status}${body.blocked ? ` ${body.blocked}` : ""}`);
    if (body.applicationId) {
      // The worker blocks a test profile's run on a real board before any browser: wait for it to settle.
      let status = "queued";
      for (let i = 0; i < 20 && ["queued", "inspecting"].includes(status); i++) {
        await sleep(1500);
        status = (await db.application.findUnique({ where: { id: body.applicationId }, select: { status: true } }))?.status ?? "gone";
      }
      ok("the test profile's run went no further than the runner's guard", !["filling", "submitted"].includes(status), status);
      const after = await get(`/search?q=${token}`, cookie);
      ok("signed in: the card shows the application in place of Apply", after.body.includes(`/applications/${body.applicationId}`));
    }
  } finally {
    if (ids.user) {
      await db.application.deleteMany({ where: { userId: ids.user } });
      await db.swipe.deleteMany({ where: { userId: ids.user } });
      await db.user.deleteMany({ where: { id: ids.user } });
    }
    await db.job.deleteMany({ where: { id: { in: ids.jobs } } });
    await db.company.deleteMany({ where: { id: { in: ids.companies } } });
    if (ids.employer) await db.employer.deleteMany({ where: { id: ids.employer } });
  }
  console.log(failed === 0 ? "PASS search-pages-smoke" : `FAIL search-pages-smoke (${failed})`);
  await db.$disconnect();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error(error);
  await db.$disconnect();
  process.exit(1);
});
