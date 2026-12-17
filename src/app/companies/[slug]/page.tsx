import type { Metadata } from "next";
import { cache, Suspense } from "react";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { after } from "next/server";
import { Screen } from "@/components/patterns/layout";
import { applyFromShare } from "@/app/j/[slug]/actions";
import { ShareNotice } from "@/app/j/[slug]/share-sections";
import { PublicNav } from "@/components/site/public-nav";
import { getCurrentUser } from "@/lib/auth";
import { cachedFeedScore } from "@/lib/feed-cache";
import { statusMeta } from "@/lib/status-meta";
import { departmentLabel, isDepartment } from "@/lib/department";
import { daysSince, postedLabel } from "@/lib/job-facts";
import { absoluteUrl, jobPath } from "@/lib/job-slug";
import { shareLinksEnabled } from "@/lib/share-gate";
import { db } from "@/lib/db";
import { companyProfile, type CompanyProfile } from "@/modules/jobs/company-profile";
import { companyStats, employerPage, myApplicationsAt, publicEmployerPage, parseEmployerFilters, type CompanyStats, type EmployerJobRow, type MyApplication } from "@/modules/jobs/employer-pages";
import { candidateSkills, withImplied } from "@/modules/jobs/skills";
import { employerFits } from "@/modules/jobs/browse";
import { heldHistory, heldReason } from "@/modules/jobs/held";
import { loadRules } from "@/modules/governance";
import { SignInCard } from "@/app/search/parts";
import { applyToMatching, signInToCompany } from "../actions";
import { ApplyAll } from "../apply-all";
import { companyHref, Filters, JsonLd, Pager } from "../parts";
import { type JobStatus } from "../job-cards";
import { CompanyTabs } from "../company-tabs";
import { AboutPanel, AboutPanelLoading, CompanyHead, RoleCard, StatsCard, StatsCardLoading, tagOf } from "../company-view";

type Query = Record<string, string | string[] | undefined>;
type Props = { params: Promise<{ slug: string }>; searchParams: Promise<Query> };

const pageOf = (query: Query) => Number(Array.isArray(query.page) ? query.page[0] : query.page) || 1;
// One read for the metadata and the page (the arguments are plain values so the two calls share it). The metadata is the
// signed-out page's, what a search engine reads; signed in, Naukri's jobs are listed too (Q7).
const load = cache((slug: string, page: number, q: string, f: string, signedIn: boolean) => {
  const filters = { q, department: isDepartment(f) ? f : null };
  return signedIn ? employerPage(slug, page, filters, null, true) : publicEmployerPage(slug, page, filters);
});

// Development reads a database across the world; production sits beside it.
const FITS_BUDGET_MS = process.env.NODE_ENV === "production" ? 2000 : 8000;

/** A promise's value, or null when it fails or takes longer than the budget. */
function withinBudget<T>(promise: Promise<T>): Promise<T | null> {
  return Promise.race([promise.catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), FITS_BUDGET_MS))]);
}
const filtersOf = (query: Query) => parseEmployerFilters({ q: query.q, f: query.f });

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const filters = filtersOf(query);
  const found = await load(slug, pageOf(query), filters.q, filters.department ?? "", false);
  if (!found || found.kind !== "page") return { title: "Wingman", robots: { index: false, follow: false } };
  const { employer } = found;
  const count = employer.openJobs;
  const title = `${employer.name} jobs: ${count.toLocaleString("en-IN")} open ${count === 1 ? "job" : "jobs"} | Wingman`;
  const description = `${count.toLocaleString("en-IN")} open ${count === 1 ? "job" : "jobs"} at ${employer.name}. Upload your resume once and your agent applies for you.`;
  const url = absoluteUrl(`/companies/${employer.slug}`);
  // A search or a department is a view of the same page, not another page to index.
  const filtered = Boolean(filters.q || filters.department);
  return {
    title,
    description,
    alternates: { canonical: url },
    // A company whose open jobs are all on Naukri lists none publicly: nothing to index (Q7).
    robots: filtered || employer.publicJobs === 0 ? { index: false, follow: true } : { index: true, follow: true },
    openGraph: { type: "website", siteName: "Wingman", title, description, url },
    twitter: { card: "summary_large_image", title, description }, // the site card (app/opengraph-image.tsx), full size
  };
}

/** The facts on a card: place, experience, how long ago, pay: whichever the posting gives. */
function factsOf(job: EmployerJobRow): string[] {
  const place = job.location || "Location not listed";
  const where = job.remoteType === "remote" && !/remote/i.test(place) ? `${place}, remote` : place;
  return [where, job.experience, postedLabel(daysSince(job.postedAt))].filter((fact): fact is string => Boolean(fact));
}

/** /companies/<slug> (design/companies-v2.html 1-4, C5): one employer, who it is and how it hires, its open jobs. */
export default async function CompanyPage({ params, searchParams }: Props) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const filters = filtersOf(query);
  const user = await getCurrentUser();
  // Signed in with a profile (Phase X, X4): each job judged against it; the matching ones come first, the rest say why.
  // C2 (docs/companies/TDD.md 3.3): only verdicts already made, read alongside the jobs, so the page never waits on the
  // model; the model judges the rest after the response is sent, ready for the next visit.
  const fitsOf = user?.hasProfile
    ? (employerId: string) => {
        const userId = user.id;
        after(() => employerFits(userId, employerId).catch(() => undefined));
        return withinBudget(employerFits(userId, employerId, { cachedOnly: true }));
      }
    : null;
  const heldRead = user ? heldHistory(user.id) : null; // beside the jobs, not after them
  heldRead?.catch(() => undefined); // awaited below, unless the page ends before it
  const found = fitsOf ? await employerPage(slug, pageOf(query), filters, fitsOf, true) : await load(slug, pageOf(query), filters.q, filters.department ?? "", Boolean(user));
  if (!found) notFound();
  if (found.kind === "redirect") permanentRedirect(`/companies/${found.slug}`);
  const fits = fitsOf ? found.matched.length > 0 || [...found.india, ...found.abroad].some((job) => job.fit) : false;
  if (found.kind !== "page") notFound();
  const { employer, matched, india, abroad, page, pages, total, all, departments, hidden } = found;
  // Who the company is and how it hires (C3, C5): read beside the rest and streamed in, so the roles never wait on them.
  const facts = Promise.all([companyProfile(employer.id).catch(() => null), companyStats(employer.id)]);
  const you = user?.hasProfile ? yourSkills(user.id) : Promise.resolve(null);
  // Signed in: what they have already done at this employer.
  const mine = user ? await myApplicationsAt(user.id, employer.id, [...matched, ...india, ...abroad].map((job) => job.id)) : null;
  // What the swipe check would refuse before Apply is tapped: the role already applied to under another listing, or this
  // employer at its weekly limit. Said on the card up front, not after a tap (28 Nov).
  const held = await heldRead;
  const heldOf = (job: EmployerJobRow) => (held ? heldReason(held, { employerId: employer.id, companyId: "", title: job.title }, employer.name) : null);
  // The matching jobs they haven't applied to and can: what "Apply to the N that fit" sends (X5).
  const open = matched.filter((job) => !mine?.byJob.has(job.id) && !heldOf(job));
  const statusOf = (application: MyApplication | undefined): JobStatus | null => {
    if (!application) return null;
    const meta = statusMeta(application.status);
    return { label: meta.label, group: meta.group, href: `/applications/${application.applicationId}` };
  };
  const linked = shareLinksEnabled();
  const url = absoluteUrl(`/companies/${employer.slug}`);
  const filtered = Boolean(filters.q || filters.department);
  // Signed in with matches, the page opens on them ("For you"); All lists every role (C5, board 1).
  const viewAll = query.view === "all";
  const forYou = fits && matched.length > 0 && !filtered && !viewAll;
  const keepAll = fits && matched.length > 0 && !filtered;
  const pageHref = (n: number) => companyHref(employer.slug, filters, n) + (keepAll ? `${n > 1 ? "&" : "?"}view=all` : "");
  const here = forYou ? companyHref(employer.slug, filters) : pageHref(page);
  const cards = (jobs: EmployerJobRow[]) => (
    <ul className="m-0 mt-3 flex list-none flex-col gap-2.5 p-0 lg:mt-4">
      {jobs.map((job) => {
        const status = statusOf(mine?.byJob.get(job.id));
        // What already happened first, then why Apply would be refused (applied under another listing, the weekly limit), then why it doesn't fit.
        const why = status || mine?.byJob.has(job.id) ? null : (heldOf(job) ?? (job.fit && !job.fit.matches ? (job.fit.reasons[0] ?? null) : null));
        return (
          <RoleCard
            key={job.id}
            title={job.title}
            // Signed in, the app's own job page (it has Naukri's jobs, and Apply returns here); signed out, the public one.
            href={user ? `/jobs/${job.id}?back=${encodeURIComponent(here)}` : linked ? `${jobPath({ id: job.id, title: job.title, company: { name: job.companyName } })}#co` : null}
            facts={factsOf(job).join(" · ")}
            isNew={job.isNew}
            why={why}
            // A ring only for a role that fits: one that doesn't says why instead of showing a low number.
            score={job.fit ? (job.fit.matches ? job.fit.score : null) : user?.hasProfile ? cachedFeedScore(user.id, job.id) : null}
            status={status}
            // A job that doesn't match the profile has no Apply (owner, 27 Nov): its reason shows instead.
            apply={job.applyable && (!job.fit || job.fit.matches) && !heldOf(job) ? applyFromShare.bind(null, job.id) : null}
          />
        );
      })}
    </ul>
  );
  const others = india.length + abroad.length;
  const roles = (
    <>
      {all > 0 || filtered ? (
        <Filters slug={employer.slug} name={employer.name} departments={departments} all={all} filters={filters} forYou={fits && matched.length > 0 ? { count: matched.length, selected: forYou } : null} />
      ) : null}
      {mine && mine.applied > 0 ? (
        <p className="m-0 mt-4 type-meta text-muted-foreground">
          You have applied to {mine.applied} {mine.applied === 1 ? "role" : "roles"} here{mine.sent > 0 ? `, ${mine.sent} sent` : ""}.{" "}
          <Link href="/applications" className="text-foreground underline decoration-1 underline-offset-4">
            See them
          </Link>
        </p>
      ) : null}
      {total === 0 && matched.length === 0 && hidden > 0 && !filtered ? (
        // Every open job here is a signed-in one (Q7, docs/search/TDD.md 4.2): the count, no board named.
        <SignInCard title={`${n(hidden)} ${hidden === 1 ? "role" : "roles"} inside`} action={signInToCompany.bind(null, employer.slug)}>
          Sign in to see them, how well each fits you, and let Wingman apply.
        </SignInCard>
      ) : total === 0 && matched.length === 0 ? (
        <ShareNotice title="No roles match">
          {filters.q ? `Nothing here matches “${filters.q}”` : "Nothing here"}
          {filters.department ? ` in ${departmentLabel(filters.department)}` : ""}.{" "}
          <Link href={companyHref(employer.slug, { q: "", department: null })} className="underline decoration-1 underline-offset-4">
            Show all {n(employer.openJobs)} roles
          </Link>
        </ShareNotice>
      ) : (
        <>
          {filtered ? (
            <p className="m-0 mt-4 type-meta text-muted-foreground">
              {n(total + matched.length)} {total + matched.length === 1 ? "role" : "roles"}
              {filters.department ? ` in ${departmentLabel(filters.department)}` : ""}
              {filters.q ? ` matching “${filters.q}”` : ""}
            </p>
          ) : null}
          {!filtered && employer.openIndia === 0 ? <ShareNotice title="None in India right now">Its open roles are in other countries.</ShareNotice> : null}
          {fits && matched.length === 0 && !filtered ? (
            <p className="m-0 mt-4 type-meta text-muted-foreground">None of these match your profile right now. Each says why.</p>
          ) : null}
          {matched.length > 0 && (forYou || page === 1) ? cards(matched) : null}
          {forYou ? (
            others > 0 ? (
              <Link href={`/companies/${employer.slug}?view=all`} className="mt-4 flex min-h-11 items-center justify-center type-body text-muted-foreground underline decoration-1 underline-offset-4">
                Show all {n(all)} roles
              </Link>
            ) : null
          ) : (
            <>
              {fits && matched.length > 0 && others > 0 ? <h2 className="m-0 mt-7 type-section">Other roles here</h2> : null}
              {india.length > 0 ? cards(india) : null}
              {abroad.length > 0 ? (
                <>
                  <h2 className="m-0 mt-7 type-section">Outside India</h2>
                  {cards(abroad)}
                </>
              ) : null}
              <Pager href={pageHref} page={page} pages={pages} />
            </>
          )}
          {hidden > 0 ? (
            <SignInCard title={`${n(hidden)} more ${hidden === 1 ? "role" : "roles"} inside`} action={signInToCompany.bind(null, employer.slug)}>
              Sign in to see them all, how well each fits you, and let Wingman apply.
            </SignInCard>
          ) : null}
          {open.length > 0 ? (
            // One action, held at the bottom on a phone (board 1); under the list on a large screen.
            <div className="sticky bottom-0 z-10 -mx-5 mt-4 bg-background/90 px-5 pt-3 pb-[max(20px,env(safe-area-inset-bottom))] backdrop-blur-sm lg:static lg:mx-0 lg:bg-transparent lg:p-0 lg:backdrop-blur-none">
              <ApplyAll
                className="w-full lg:w-auto"
                company={employer.name}
                jobs={open.map((job) => ({ id: job.id, title: job.title, score: job.fit?.score ?? null }))}
                perWeek={loadRules().max_per_company_per_week}
                action={applyToMatching.bind(null, employer.slug)}
              />
            </div>
          ) : null}
        </>
      )}
    </>
  );
  return (
    <Screen className="px-5 pb-10 lg:max-w-270 lg:pb-16">
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "Organization",
          name: employer.name,
          url: employer.domain ? `https://${employer.domain}` : url,
          ...(employer.logoUrl && /^https:\/\//.test(employer.logoUrl) ? { logo: employer.logoUrl } : {}),
        }}
      />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Companies", item: absoluteUrl("/companies") },
            { "@type": "ListItem", position: 2, name: employer.name, item: url },
          ],
        }}
      />
      <PublicNav section="companies" signedIn={Boolean(user)} here={employer.name} parent={{ href: "/companies", label: "Companies" }} />
      <CompanyHead
        name={employer.name}
        logoUrl={employer.logoUrl}
        domain={employer.domain}
        tag={
          <Suspense fallback={null}>
            <Tag facts={facts} />
          </Suspense>
        }
        stats={
          <Suspense fallback={<StatsCardLoading open={employer.openJobs} />}>
            <Stats facts={facts} open={employer.openJobs} />
          </Suspense>
        }
      />
      <CompanyTabs
        initial={query.tab === "about" ? "about" : "roles"}
        roles={roles}
        about={
          <Suspense fallback={<AboutPanelLoading />}>
            <About facts={facts} you={you} slug={employer.slug} name={employer.name} />
          </Suspense>
        }
      />
    </Screen>
  );
}

type Facts = Promise<[CompanyProfile | null, CompanyStats]>;

async function Tag({ facts }: { facts: Facts }) {
  const [profile] = await facts.catch(() => [null] as const);
  return tagOf(profile);
}

async function Stats({ facts, open }: { facts: Facts; open: number }) {
  const read = await facts.catch(() => null);
  return <StatsCard open={open} week={read?.[1].week ?? null} years={read?.[1].years ?? null} />;
}

async function About({ facts, you, slug, name }: { facts: Facts; you: Promise<{ skills: Set<string>; years: number | null } | null>; slug: string; name: string }) {
  const [read, mine] = await Promise.all([facts.catch(() => null), you.catch(() => null)]);
  if (!read) return <p className="m-0 mt-5 type-body text-muted-foreground lg:mt-0">This didn&apos;t load. Reload the page to try again.</p>;
  return <AboutPanel slug={slug} name={name} profile={read[0]} stats={read[1]} mine={mine} />;
}

/** The signed-in person's skills, in the vocabulary's names (with what they imply), and their years. */
async function yourSkills(userId: string): Promise<{ skills: Set<string>; years: number | null } | null> {
  const profile = await db.profile.findUnique({ where: { userId }, select: { skills: true, resumeText: true, yearsExperience: true } });
  if (!profile) return null;
  return { skills: withImplied(candidateSkills(profile)), years: profile.yearsExperience };
}

const n = (count: number) => count.toLocaleString("en-IN");
