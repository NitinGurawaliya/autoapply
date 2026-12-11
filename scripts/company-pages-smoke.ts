// The public company pages over HTTP, signed out (src/app/companies, docs/employers/TDD.md 4.9, W6). Throwaway employers
// and jobs (names carry a stamp), deleted at the end. Start the app first, then:
//   BASE=http://localhost:3000 npx tsx scripts/company-pages-smoke.ts
import { randomBytes } from "node:crypto";
import { db } from "../src/lib/db";
import { companyPagesEnabled } from "../src/lib/company-pages-gate";
import { refreshEmployerCounts } from "../src/modules/jobs/employers";
import { directoryLetter, employerPage } from "../src/modules/jobs/employer-pages";

const BASE = (process.env.BASE ?? "http://localhost:3000").replace(/\/$/, "");
let failed = 0;
function ok(name: string, pass: boolean, detail = "") {
  if (!pass) failed += 1;
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}
async function get(path: string, manual = false, cookie = "") {
  const response = await fetch(`${BASE}${path}`, { redirect: manual ? "manual" : "follow", headers: { "user-agent": "company-pages-smoke", ...(cookie ? { cookie } : {}) } });
  return { status: response.status, location: response.headers.get("location"), body: await response.text() };
}

async function main() {
  const stamp = Date.now();
  const now = new Date();
  const ids = { employers: [] as string[], companies: [] as string[], jobs: [] as string[], users: [] as string[] };
  const employer = async (key: string, domain: string | null) => {
    const row = await db.employer.create({ data: { slug: `w6-${key}-${stamp}`, name: `W6 ${key} ${stamp}`, nameKey: `w6${key}${stamp}`, domain } });
    ids.employers.push(row.id);
    return row;
  };
  const company = async (tag: string, employerId: string, source = "mock") => {
    const row = await db.company.create({ data: { source, slug: `w6-${stamp}-${tag}`, name: `W6 Co ${tag} ${stamp}`, active: false, employerId, lastFetchedAt: now } });
    ids.companies.push(row.id);
    return row;
  };
  const job = async (companyId: string, tag: string, source: string, title: string, eligibility = "india") => {
    const row = await db.job.create({
      data: { source, externalId: `w6-${stamp}-${tag}`, companyId, title, location: "Bengaluru", country: eligibility === "india" ? "IN" : "US", remoteType: "onsite", description: "Fixture", applyUrl: `https://${source}.example.com/${tag}`, postedAt: now, fetchedAt: now, eligibility, raw: {} },
    });
    ids.jobs.push(row.id);
    return row;
  };
  try {
    const multi = await employer("multi", `w6multi${stamp}.example.com`);
    const gh = await company("gh", multi.id);
    const lever = await company("lever", multi.id);
    const naukriCo = await company("nk", multi.id, "naukri");
    const ghJob = await job(gh.id, "g1", "greenhouse", `W6 Greenhouse Role ${stamp}`);
    const leverJob = await job(lever.id, "l1", "lever", `W6 Lever Role ${stamp}`);
    await job(lever.id, "l2", "lever", `W6 Abroad Role ${stamp}`, "abroad");
    const sentJob = await job(gh.id, "s1", "greenhouse", `W6 Senior Account Executive ${stamp}`);
    await job(naukriCo.id, "n1", "naukri", `W6 NAUKRI ONLY JOB ${stamp}`);
    const naukriOnly = await employer("naukrionly", null);
    const nk2 = await company("nk2", naukriOnly.id, "naukri");
    await job(nk2.id, "n2", "naukri", `W6 Naukri Alone ${stamp}`);
    const merged = await employer("merged", null);
    await db.employerAlias.create({ data: { slug: `w6-old-${stamp}`, employerId: multi.id } });
    ids.employers.push(merged.id);
    await refreshEmployerCounts();

    const index = await get("/companies");
    ok("/companies answers 200 with letter links", index.status === 200 && index.body.includes("/companies/browse/"), String(index.status));
    // The server keeps a letter's list an hour (C4), so the new employer is looked for in a fresh read here.
    let listed = false;
    for (let at = 1, pages = 1; at <= pages && !listed; at++) {
      const read = await directoryLetter("w", at);
      pages = read.pages;
      listed = read.rows.some((row) => row.name === `W6 multi ${stamp}`);
    }
    ok("/companies/browse/w answers 200 and the employer is under W", (await get("/companies/browse/w")).status === 200 && listed);
    ok("/companies/browse/%2E is a 404", (await get("/companies/browse/%2E")).status === 404);
    ok("/companies/browse/ab is a 404", (await get("/companies/browse/ab")).status === 404);

    const page = await get(`/companies/w6-multi-${stamp}`);
    ok("the multi-board employer's page answers 200", page.status === 200, String(page.status));
    ok("it lists a job from each of two boards", page.body.includes(`W6 Greenhouse Role ${stamp}`) && page.body.includes(`W6 Lever Role ${stamp}`));
    // C5 (design/companies-v2.html): the three numbers, then Roles and About.
    ok("it shows its numbers and the Roles and About tabs", /open roles/.test(page.body) && /role="tab"[^>]*>Roles</.test(page.body.replace(/<!-- -->/g, "")) && />About</.test(page.body));
    ok("the job outside India is listed apart", page.body.includes(`W6 Abroad Role ${stamp}`) && page.body.includes("Outside India"));
    ok("a Naukri job of the same employer is not on it", !page.body.includes("NAUKRI ONLY JOB"));
    ok("it carries Organization data", page.body.includes('"@type":"Organization"') && page.body.includes(`https://w6multi${stamp}.example.com`));
    ok("its jobs link to their own pages with ?s=co (share pages on)", /href="\/j\/[^"]*\?s=co"/.test(page.body));

    // The department chips, the search and the filter (a view of the same page: not indexed).
    ok("it shows department chips with counts", page.body.includes("Sales &amp; Business") && page.body.includes("Other roles") && /All[\s\S]{0,80}4/.test(page.body.replace(/<!-- -->/g, "")));
    ok("it has a search box for the company's jobs", /type="search"[^>]*name="q"|name="q"[^>]*type="search"/.test(page.body));
    ok("each role card opens its job's page, where Apply is", (page.body.match(/href="\/j\/[^"]*\?s=co"/g) ?? []).length >= 4);
    const searched = await get(`/companies/w6-multi-${stamp}?q=lever`);
    ok("?q= narrows the jobs by title", searched.body.includes(`W6 Lever Role ${stamp}`) && !searched.body.includes(`W6 Greenhouse Role ${stamp}`));
    ok("a search is a view, not a page to index", /<meta name="robots" content="noindex/.test(searched.body));
    const sales = await get(`/companies/w6-multi-${stamp}?f=sales`);
    ok("?f= shows one department", sales.body.includes(`W6 Senior Account Executive ${stamp}`) && !sales.body.includes(`W6 Lever Role ${stamp}`));
    ok("an unknown department is ignored", (await get(`/companies/w6-multi-${stamp}?f=nonsense`)).body.includes(`W6 Lever Role ${stamp}`));
    const none = await get(`/companies/w6-multi-${stamp}?q=zzzzqq`);
    ok("a search with no match says so and offers all jobs", none.status === 200 && none.body.includes("No roles match") && none.body.includes("Show all"));
    ok("the plain page is indexable", /<meta name="robots" content="index, follow"/.test(page.body));

    // Signed in: a person with a profile and one sent application here.
    const user = await db.user.create({ data: { email: `w6-${stamp}@wingman.local`, name: "W6 Person" } });
    ids.users.push(user.id);
    await db.profile.create({ data: { userId: user.id, resumeKey: `resumes/${user.id}/resume.pdf`, resumeText: "x", fullName: "W6 Person", email: user.email, skills: [], experience: [], education: [], rawJson: {} } });
    const token = randomBytes(16).toString("hex");
    await db.session.create({ data: { sessionToken: token, userId: user.id, expires: new Date(Date.now() + 600_000) } });
    await db.application.create({ data: { userId: user.id, jobId: sentJob.id, status: "submitted", fields: [], pendingQuestions: [], submittedAt: new Date() } });
    const signedIn = await get(`/companies/w6-multi-${stamp}`, false, `authjs.session-token=${token}`);
    ok("signed in: the top bar says Your feed, not Sign in", signedIn.status === 200 && signedIn.body.includes("Your feed") && !/>Sign in</.test(signedIn.body));
    ok("signed in: a line says what they have done here", /You have applied to 1 role here/.test(signedIn.body.replace(/<!-- -->/g, "")));
    ok("signed in: the job they applied to shows Sent", />Sent</.test(signedIn.body.replace(/<!-- -->/g, "")));
    ok("signed out: no personal line and no Sent", !/You have applied/.test(page.body) && !/>Sent</.test(page.body));

    // Phase X, X4: signed in, the jobs are judged against the profile; the matching ones come first, the rest say why.
    const flat = signedIn.body.replace(/<!-- -->/g, "");
    // C5: with matches the page opens on them ("For you"); All lists them first, then "Other roles here".
    const all = (await get(`/companies/w6-multi-${stamp}?view=all`, false, `authjs.session-token=${token}`)).body.replace(/<!-- -->/g, "");
    // This profile is nearly empty: whether anything fits, the page says what it judged ("For you", or none fit).
    ok("signed in: the roles are judged against the profile", />For you </.test(flat) || flat.includes("None of these match your profile right now"));
    ok("signed in: a job outside the profile says why", />Not a tech role</.test(all));
    ok("signed in: a job on a board the agent can't use says so", all.includes("Your agent can&#x27;t apply on this board yet") || all.includes("Your agent can't apply on this board yet"));
    ok("signed in: no Apply on a job that doesn't match", (signedIn.body.match(/\$ACTION_\d+:0/g) ?? []).length === 0, String((signedIn.body.match(/\$ACTION_\d+:0/g) ?? []).length));
    ok("signed out: no fit shown", !/Matches your profile|Doesn(&#x27;|')t match your profile/.test(page.body));
    const fits = new Map([
      [ghJob.id, { matches: true, hard: false, score: 80, reasons: [] }],
      [leverJob.id, { matches: false, hard: true, score: null, reasons: ["W6 reason"] }],
      [sentJob.id, { matches: true, hard: false, score: 90, reasons: [] }],
    ]);
    const split = await employerPage(`w6-multi-${stamp}`, 1, { q: "", department: null }, fits);
    ok(
      "the matching jobs leave the pages for their own group, best first",
      split?.kind === "page" && split.matched.map((row) => row.id).join() === [sentJob.id, ghJob.id].join() && split.india.every((row) => !fits.get(row.id)?.matches) && split.indiaTotal === split.india.length,
    );
    ok("the others carry their reason", split?.kind === "page" && split.india.find((row) => row.id === leverJob.id)?.fit?.reasons[0] === "W6 reason");
    const plain = await employerPage(`w6-multi-${stamp}`, 1);
    ok("without fits the page is as before", plain?.kind === "page" && plain.matched.length === 0 && [...plain.india, ...plain.abroad].every((row) => row.fit === null));

    // The same role listed on the employer's other board account: marked up front, not refused after a tap (28 Nov).
    await job(lever.id, "s2", "lever", `W6 Senior Account Executive ${stamp}`);
    const held = (await get(`/companies/w6-multi-${stamp}`, false, `authjs.session-token=${token}`)).body.replace(/<!-- -->/g, "");
    ok("signed in: the same role on another board account says it was already applied to", held.includes("You already applied to this role"));
    ok("signed out: no such line", !(await get(`/companies/w6-multi-${stamp}`)).body.includes("You already applied to this role"));

    // Q7 (owner, 11 Dec, docs/search/TDD.md 4.2): a Naukri-only employer has a page, its jobs counted and listed only signed in.
    const naukriOut = await get(`/companies/w6-naukrionly-${stamp}`);
    ok("a Naukri-only employer: signed out, counted, not listed, not indexed", naukriOut.status === 200 && !naukriOut.body.includes(`W6 Naukri Alone ${stamp}`) && naukriOut.body.includes("Sign in to see them") && /noindex/.test(naukriOut.body));
    ok("a Naukri-only employer: signed in, listed", (await get(`/companies/w6-naukrionly-${stamp}`, false, `authjs.session-token=${token}`)).body.includes(`W6 Naukri Alone ${stamp}`));
    const everything = [index, page, await get("/companies/browse/w")].map((r) => r.body).join("\n");
    ok("no response mentions naukri.com", !/naukri\.com/i.test(everything));

    const alias = await get(`/companies/w6-old-${stamp}`, true);
    ok("an old slug answers 308 to the live one", alias.status === 308 && (alias.location ?? "").endsWith(`/companies/w6-multi-${stamp}`), `${alias.status} ${alias.location}`);
    ok("an unknown slug is a 404", (await get("/companies/no-such-company-w6")).status === 404);
    ok("a slug with a dot never reaches a page", (await get("/companies/x.y")).status === 404);
    ok("an employer with no open public job is a 404", (await get(`/companies/w6-merged-${stamp}`)).status === 404);

    // The gate (unit check): COMPANY_PAGES wins; unset follows NODE_ENV.
    const env = process.env as Record<string, string | undefined>;
    const saved = { pages: env.COMPANY_PAGES, node: env.NODE_ENV };
    env.COMPANY_PAGES = "0";
    const off = companyPagesEnabled();
    env.COMPANY_PAGES = "1";
    const on = companyPagesEnabled();
    delete env.COMPANY_PAGES;
    env.NODE_ENV = "production";
    const prod = companyPagesEnabled();
    env.NODE_ENV = "development";
    const dev = companyPagesEnabled();
    env.COMPANY_PAGES = saved.pages;
    env.NODE_ENV = saved.node;
    if (saved.pages === undefined) delete env.COMPANY_PAGES;
    ok("the gate: 0 is off, 1 is on, unset is off in production and on in development", !off && on && !prod && dev, `${off} ${on} ${prod} ${dev}`);
  } finally {
    await db.user.deleteMany({ where: { id: { in: ids.users } } });
    await db.job.deleteMany({ where: { id: { in: ids.jobs } } });
    await db.company.deleteMany({ where: { id: { in: ids.companies } } });
    await db.employer.deleteMany({ where: { id: { in: ids.employers } } });
  }
  console.log(failed === 0 ? "PASS company-pages-smoke" : `FAIL company-pages-smoke (${failed})`);
  await db.$disconnect();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error(error);
  await db.$disconnect();
  process.exit(1);
});
