// The daily jobsinblr run's choices (modules/jobs/jobsinblrIngest.ts), no network and no writes: which listed jobs are
// read (new and recent), which are stamped seen (ours), and the company slug.
//   npx tsx scripts/jobsinblr-ingest-test.ts
import { companySlugOf, outsideBoardOf, planJobsinblr } from "../src/modules/jobs/jobsinblrIngest";
import { hiristJobId, hiristListingOf } from "../src/modules/jobs/jobsinblrHirist";
import { workdayJobOf, workdayPostingOf } from "../src/modules/jobs/jobsinblrWorkday";
import { outsideBoardOfLink } from "../src/modules/jobs/outsideBoards";
import { JOBSINBLR_HUBS } from "../src/modules/jobs/slugSources/jobsinblr";
import { tagPosting } from "../src/modules/jobs/tagging";

const now = Date.parse("2026-12-11T00:00:00Z");
const day = (n: number) => new Date(now - n * 24 * 60 * 60 * 1000).toISOString();
const job = (id: string, posted: number) => ({ id, title: "Python Developer", company: "Acme", via: "naukri", postedAt: day(posted) });

const failures: string[] = [];
const check = (name: string, ok: boolean) => {
  if (!ok) failures.push(name);
};

const plan = planJobsinblr([job("a", 1), job("b", 2), job("c", 6), job("d", 10), job("e", 12)], new Set(["b", "e"]), now, 7);
check("ours are seen, whatever their age", JSON.stringify(plan.seen) === JSON.stringify(["b", "e"]));
check("new and within 7 days are read", JSON.stringify(plan.todo.map((j) => j.id)) === JSON.stringify(["a", "c"]));
check("new but older than 7 days are left", plan.old === 1);
check("nothing read twice: an imported job is never in todo", !plan.todo.some((j) => j.id === "b"));

const byName = new Map([["nobroker", "held-slug"]]);
check("Naukri's group from the logo", companySlugOf("NoBroker", "https://img.naukimg.com/logo_images/groups/v1/mobile/1194340.gif", byName) === "1194340");
check("else the company we hold by name", companySlugOf("No Broker", null, byName) === "held-slug");
check("else its name", companySlugOf("Acme Labs Pvt. Ltd.", null, byName) === "acme-labs-pvt-ltd");

// Workday (12 Dec): both address forms name the same career site and posting, with the board ingest's id.
const a = workdayPostingOf("https://wf.wd1.myworkdayjobs.com/en-US/WellsFargoJobs/job/Bengaluru-India/Senior-Engineer_R-589928?src=x");
const b = workdayPostingOf("https://wd1.myworkdaysite.com/en-US/recruiting/wf/WellsFargoJobs/job/Bengaluru-India/Senior-Engineer_R-589928");
check("a Workday address gives the career site and the board ingest's posting id", a?.slug === "wf.wd1/WellsFargoJobs" && a.externalId === "wf:Senior-Engineer_R-589928" && a.externalPath === "/job/Bengaluru-India/Senior-Engineer_R-589928");
check("myworkdaysite.com is the same posting, applied on myworkdayjobs.com", JSON.stringify(a) === JSON.stringify(b) && b?.applyUrl === "https://wf.wd1.myworkdayjobs.com/WellsFargoJobs/job/Bengaluru-India/Senior-Engineer_R-589928");
check("anything else is not a posting", [workdayPostingOf("https://wf.wd1.myworkdayjobs.com/en-US/WellsFargoJobs"), workdayPostingOf("https://www.naukri.com/job-listings-x-123456789012"), workdayPostingOf("http://wf.wd1.myworkdayjobs.com/S/job/a/b")].every((x) => x === null));
const made = workdayJobOf("jib1", { title: "Engineer", metadataPostedAt: "2026-12-11T00:00:00.000Z", applyLinks: [{ link: "https://ad.doubleclick.net/x" }, { link: "https://wd1.myworkdaysite.com/recruiting/wf/WellsFargoJobs/job/Bengaluru-India/Engineer_R-1" }], company: { name: "Wells Fargo" }, locations: [{ city: "Bengaluru", state: "Karnataka", country: "India" }], description: "<p>Build things</p>" });
check("a jobsinblr record becomes the Workday job, its jobsinblr id kept", made?.job.externalId === "wf:Engineer_R-1" && made.job.location === "Bengaluru" && made.company === "Wells Fargo" && made.job.raw.jobsinblrId === "jib1" && made.job.description.includes("Build things"));

// Remote and unplaced Workday jobs (18 Dec): jobsinblr says "India" for all of them, so the posting's address or text decides.
const wd = (path: string, over: object = {}) => {
  const it = workdayJobOf("jib9", { title: "Engineer", metadataPostedAt: "2026-12-11T00:00:00.000Z", applyLinks: [{ link: `https://wf.wd1.myworkdayjobs.com/S/job/${path}` }], company: { name: "W" }, locations: [{ city: "Remote", state: "Remote", country: "India" }], workMode: "remote", description: "<p>Build things</p>", ...over });
  return it ? tagPosting(it.job).eligibility : null;
};
check("a remote US job is not an India one", wd("CA-Remote/Engineer_R-1") === "abroad" && wd("Remote-United-States/Engineer_R-1") === "abroad" && wd("Engineer_R-1") === "unknown");
check("a remote India job is", wd("Remote-India/Engineer_R-1") === "remote_india" && wd("Engineer_R-1", { description: "Open to candidates based in India." }) === "remote_india");
check("a job with no place is placed by its address, else left out", wd("Pune-India/Engineer_R-1", { locations: [], workMode: null }) === "india" && wd("Engineer_R-1", { locations: [], workMode: null }) === "abroad");
check("every list is paged once, the cities among them", new Set(JOBSINBLR_HUBS).size === JOBSINBLR_HUBS.length && JOBSINBLR_HUBS.includes("jobs-in-bangalore") && JOBSINBLR_HUBS.includes("work-from-home-jobs"));

// Hirist (15 Dec): stored as Hirist's own job, by the id in its address, applied on Hirist.
check("Hirist's job id from its address, only on hirist.tech /j/", hiristJobId("https://www.hirist.tech/j/piramal-sde-iii-1689371") === "1689371" && hiristJobId("https://evil.example/j/x-1689371") === null && hiristJobId("https://www.hirist.tech/c/1689371") === null);
const hiristRecord = { title: "Piramal Enterprises - SDE III", metadataPostedAt: "2026-12-11T00:00:00.000Z", applyLinks: [{ link: "https://www.hirist.tech/j/piramal-sde-iii-1689371" }], company: { name: "Piramal Finance" }, minExperience: 7, maxExperience: 10, locations: [{ city: "Bengaluru", state: "Karnataka", country: "India" }], description: "<p>Build things</p>" };
const h = hiristListingOf("jib2", hiristRecord, new Map([["piramalfinance", "4242"]]));
check("a jobsinblr record becomes the Hirist job, applied on Hirist, its company's slug kept", h?.externalId === "1689371" && h.applyKind === "site" && h.applyUrl === "https://www.hirist.tech/j/piramal-sde-iii-1689371" && h.company.slug === "4242" && h.raw.jobsinblrId === "jib2" && h.description.includes("Hirist lists 7-10 years of experience."));
check("no Hirist address: not stored", hiristListingOf("jib3", { ...hiristRecord, applyLinks: [{ link: "https://www.linkedin.com/jobs/view/1" }] }, new Map()) === null);

// Naukri sending the applicant to a board we apply on (15 Dec): the Workday posting, or the board's company.
const via = (link: string) => outsideBoardOf({ applyLinks: [{ link }] }, ["greenhouse", "smartrecruiters", "workday", "keka"]);
check("a Naukri record sent to a Workday posting is Workday's", via("https://cisco.wd5.myworkdayjobs.com/Cisco_Careers/job/Bangalore-India/Engineer_R-1")?.kind === "workday");
const sr = via("https://jobs.smartrecruiters.com/Visa/744000098765432-software-engineer");
check("one sent to SmartRecruiters names the company's board", sr?.kind === "board" && sr.source === "smartrecruiters" && sr.slug.toLowerCase() === "visa");
const gh = via("https://job-boards.greenhouse.io/acme/jobs/123");
check("one sent to Greenhouse names the company's board", gh?.kind === "board" && gh.source === "greenhouse" && gh.slug === "acme");
check("a Naukri page, a board we don't apply on or a company site is not one", [via("https://www.naukri.com/job-listings-x-121226015367"), via("https://jobs.lever.co/acme/1"), via("https://careers.ey.com/job/1"), via("https://ejwl.fa.us2.oraclecloud.com/x")].every((x) => x === null));

// Outside links (Foundit's redirectUrl, 18 Dec): a board we apply on is that board's company; anything else is not ours.
const outside = (link: string) => { const b = outsideBoardOfLink(link, ["greenhouse", "smartrecruiters", "workday"]); return b ? `${b.source}:${b.slug}` : null; };
check("an outside Greenhouse or SmartRecruiters link names that board's company", outside("https://boards.greenhouse.io/acme/jobs/123") === "greenhouse:acme" && outside("https://jobs.smartrecruiters.com/Acme1/744000012345-engineer") === "smartrecruiters:Acme1");
check("an outside Workday link names its career site, our Workday company slug", outside("https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/India-Bengaluru/Engineer_JR123") === "workday:nvidia.wd5/NVIDIAExternalCareerSite");
check("LinkedIn, a careers page, or a board we do not apply on is not ours", [outside("https://www.linkedin.com/jobs/view/123"), outside("https://careers.ibm.com/job/123"), outside("https://jobs.lever.co/acme/abc-123")].every((x) => x === null));

if (failures.length > 0) {
  console.log(`FAIL jobsinblr-ingest-test: ${failures.join("; ")}`);
  process.exitCode = 1;
} else console.log("PASS jobsinblr-ingest-test: 25 checks");
