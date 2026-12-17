// The search list and front page (design/search.html, Phase Q4-Q6), shared by /search and its landing pages /search/[hub].
import { createHash } from "node:crypto";
import { headers } from "next/headers";
import Link from "next/link";
import { PublicNav } from "@/components/site/public-nav";
import { applyFromShare } from "@/app/j/[slug]/actions";
import { getCurrentUser } from "@/lib/auth";
import { clientAddress } from "@/lib/cloudflare";
import { departmentLabel } from "@/lib/department";
import { JsonLd } from "@/components/patterns/json-ld";
import { absoluteUrl, jobPath } from "@/lib/job-slug";
import { knownOverLimit, rateLimit } from "@/lib/rate-limit";
import { roleLabel, withChange, type SearchParams } from "@/lib/search-url";
import { searchPath } from "@/lib/search-hubs";
import { shareLinksEnabled } from "@/lib/share-gate";
import { SIGNED_IN_LISTED } from "@/modules/jobs/private-sources";
import { boardLabel } from "@/lib/board-label";
import { cityLabel, REMOTE } from "@/modules/jobs/cities";
import { connectedSites, myApplicationsFor, searchJobs, searchOverview, type SearchPage, type SearchResult } from "@/modules/jobs/search";
import { searchFits } from "@/modules/jobs/browse";
import { statusMeta } from "@/lib/status-meta";
import { StatusLink } from "@/app/companies/job-cards";
import { signInToSearch } from "./actions";
import { SearchBox, SearchToggle, SwipeApply } from "./client";
import { Choices, CountList, EMPTY, FieldTiles, LinkList, Message, outlineButton, SearchCard, Section, SignInCard } from "./parts";

// Limits (docs/search/TDD.md 4.6): typed searches signed out, per address (hashed); result pages signed in, per account.
const OUT_PER_HOUR = 30;
const IN_PER_DAY = 300;

export const n = (count: number) => count.toLocaleString("en-IN");
export const chosen = (params: SearchParams) =>
  // "Browse all" is the list with nothing chosen but the order (sort=new).
  Boolean(params.q || params.cities.length || params.exp || params.field || params.role || params.employer || params.days || params.pay || params.remote || params.sort === "new");

/** "Python developer", "Infosys", "Engineering", or nothing: what a list is of. */
function subjectOf(params: SearchParams, employer: string | null): string {
  const text = params.q ? params.q.charAt(0).toUpperCase() + params.q.slice(1) : roleLabel(params.role) ?? employer ?? (params.field ? departmentLabel(params.field) : "");
  return text;
}

/** "in Bengaluru", "in India", or ", remote". */
function placeOf(params: SearchParams): string {
  if (params.cities.length !== 1) return "in India";
  return params.cities[0] === REMOTE.key ? "that are remote" : `in ${cityLabel(params.cities[0]) ?? "India"}`;
}

/** A landing page's one line: the newest and who hires most. */
function introOf(params: SearchParams, found: SearchPage) {
  const newest = found.facets?.days.find((option) => option.key === "3")?.count ?? 0;
  const top = (found.facets?.employers ?? []).slice(0, 3).map((employer) => employer.label);
  // In a sentence: "backend developer", but "DevOps" and "AI / ML" kept as written.
  const subject = subjectOf(params, null);
  const word = subject.split(" ")[0] ?? "";
  const what = /[A-Z]/.test(word.slice(1)) ? subject : subject.charAt(0).toLowerCase() + subject.slice(1);
  const remote = params.cities.length === 1 && params.cities[0] === REMOTE.key;
  const lead = `Every ${remote ? "remote " : ""}${what ? `${what} ` : ""}job ${remote ? "" : `${placeOf(params)} `}we read${newest ? `, ${n(newest)} posted in the last 3 days` : ""}.`;
  return top.length ? `${lead} Hiring most: ${top.join(", ")}.` : lead;
}

/** The listed jobs as schema.org ItemList (TDD 4.5), each at its public page. */
function itemList(name: string, jobs: SearchResult[]) {
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name,
    itemListElement: jobs.map((job, index) => ({ "@type": "ListItem", position: index + 1, url: absoluteUrl(jobPath({ id: job.id, title: job.title, company: { name: job.company } })), name: `${job.title} at ${job.company}` })),
  };
}

export function titleOf(params: SearchParams, employer: string | null) {
  const subject = subjectOf(params, employer);
  return `${subject ? `${subject} jobs` : "Jobs"} ${placeOf(params)}`;
}

// Development reads a database across the world; production sits beside it.
const FITS_BUDGET_MS = process.env.NODE_ENV === "production" ? 2000 : 8000;

/** A promise's value, or null when it fails or takes longer than the budget. */
function withinBudget<T>(promise: Promise<T>): Promise<T | null> {
  return Promise.race([promise.catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), FITS_BUDGET_MS))]);
}

/** The time of day (India) so many seconds from now: when searching opens again. */
function clockIn(seconds: number) {
  return new Date(Date.now() + seconds * 1000).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
}

/** The address to count a signed-out visitor's searches against: hashed, never stored as it is. */
async function visitorKey() {
  const list = await headers();
  const address = clientAddress(list) || list.get("x-real-ip") || "local";
  return createHash("sha256").update(address).digest("hex").slice(0, 16);
}

export async function Front({ signedIn }: { signedIn: boolean }) {
  const overview = await searchOverview();
  const roles = overview.roles.slice(0, 12).map((role) => ({ label: `${role.label} jobs`, count: role.count, href: searchPath({ ...EMPTY, role: role.key as SearchParams["role"] }) }));
  const more = [
    { label: "Fresher jobs", count: overview.fresher, href: searchPath({ ...EMPTY, exp: "0-1" }) },
    { label: "Remote jobs", count: overview.remote, href: searchPath({ ...EMPTY, cities: [REMOTE.key] }) },
  ];
  const cities = overview.cities.slice(0, 6).map((city) => ({ label: city.label, count: city.count, href: searchPath({ ...EMPTY, cities: [city.key] }) }));
  const employers = overview.employers.slice(0, 6).map((employer) => ({ label: employer.label, count: employer.count, href: searchPath({ ...EMPTY, employer: employer.key }) }));
  return (
    <>
      <PublicNav section="jobs" signedIn={signedIn} here="Jobs in India" parent={null} />
      <h1 className="m-0 mt-1 type-hero lg:mt-4">Jobs in India</h1>
      <p className="m-0 mt-2 type-body text-muted-foreground">
        {n(overview.total)} job openings at {n(overview.companies)} companies. {n(overview.newIn3Days)} new in the last 3 days.
      </p>
      <SearchBox className="mt-5 lg:max-w-140" />
      <Section title="What do you work in?">
        <FieldTiles fields={overview.fields.filter((field) => field.count > 0).sort((a, b) => b.count - a.count).slice(0, 8)} />
        <Link href="/search?sort=new" className="mt-4 inline-flex min-h-11 items-center type-body underline decoration-line-strong decoration-1 underline-offset-4">
          Browse all {n(overview.total)} jobs in India
        </Link>
      </Section>
      <div className="lg:grid lg:grid-cols-2 lg:gap-12">
        <Section title="Jobs by city">
          <CountList rows={cities} />
        </Section>
        <Section title="Companies hiring this week">
          <CountList rows={employers} />
        </Section>
      </div>
      <div className="lg:grid lg:grid-cols-2 lg:gap-12">
        <Section title="Tech jobs">
          <LinkList rows={roles} />
        </Section>
        <Section title="By experience and work mode">
          <LinkList rows={more} />
        </Section>
      </div>
    </>
  );
}

export type User = Awaited<ReturnType<typeof getCurrentUser>>;

/** `hub`: on a landing page (Q6), which adds a line under the count and the list as `ItemList` data. */
export async function List({ params, user, hub }: { params: SearchParams; user: User; hub?: string }) {
  const keep: Record<string, string> = {};
  if (params.cities.length) keep.city = params.cities.join(",");
  if (params.exp) keep.exp = params.exp;
  // Back's way up when the person came straight here: from a city's search to the city, else to all jobs.
  const city = params.cities.length === 1 ? params.cities[0] : null;
  const cityPage = city ? searchPath({ ...EMPTY, cities: [city] }) : null;
  const parent = city && cityPage !== searchPath(params) ? { href: cityPage!, label: `Jobs in ${cityLabel(city)}` } : { href: "/search", label: "Jobs in India" };
  const top = (here: string) => <PublicNav section="jobs" signedIn={Boolean(user)} here={here} parent={parent} extra={<SearchToggle q={params.q} keep={keep} />} />;

  // Signed out, typed searches count against the visitor's hour; signed in, every result page against the day.
  // Counted beside the search, not before it (the count is four trips to the database); someone at their limit is
  // remembered here until it ends, so their next searches never reach the jobs.
  const limitKey = user ? `search:user:${user.id}` : params.q ? `search:out:${await visitorKey()}` : null;
  const known = limitKey ? knownOverLimit(limitKey) : null;
  const search = known ? null : searchJobs(params, user ? { userId: user.id } : null);
  search?.catch(() => undefined); // awaited below, unless the visitor is at their limit
  const limited = known ?? (limitKey ? await rateLimit(limitKey, user ? IN_PER_DAY : OUT_PER_HOUR, user ? 24 * 3600 : 3600) : null);
  if (limited && !limited.ok) {
    const at = clockIn(limited.retryAfterSeconds);
    return (
      <>
        {top("Search")}
        {user ? (
          <Message title={`That's ${IN_PER_DAY} pages today`}>More tomorrow. Your feed still has your matches.</Message>
        ) : (
          <>
            <Message title={`That's ${OUT_PER_HOUR} searches this hour`}>Searching opens again at {at}, or sign in to keep going.</Message>
            <SignInCard title="Keep searching" action={signInToSearch.bind(null, searchPath(params))}>
              Signed in, you see every job on every page.
            </SignInCard>
          </>
        )}
      </>
    );
  }

  const found = await (search ?? searchJobs(params, user ? { userId: user.id } : null));
  const total = found.facets?.total ?? null;
  const title = titleOf(params, found.employer?.name ?? null);
  return (
    <>
      {top(title)}
      <h1 className="m-0 type-heading lg:type-hero">{title}</h1>
      {total != null ? <p className="m-0 mt-1 type-body text-muted-foreground">{total === 0 ? "No open roles" : `${n(total)} open ${total === 1 ? "role" : "roles"}`}</p> : null}
      {hub && total ? <p className="m-0 mt-2 type-body lg:max-w-160">{introOf(params, found)}</p> : null}
      {hub && !user ? <JsonLd data={itemList(title, found.results)} /> : null}
      <Choices params={params} />
      <div className="mt-5 border-t border-line-strong pt-4" />
      <Results found={found} params={params} user={user} title={title} />
    </>
  );
}

async function Results({ found, params, user, title }: { found: SearchPage; params: SearchParams; user: User; title: string }) {
  const total = found.facets?.total ?? found.results.length;
  const here = searchPath(params);
  const subject = subjectOf(params, found.employer?.name ?? null);

  if (total === 0) {
    const wider = found.facets?.wider;
    const widen: { count: number; href: string; text: string } | null =
      params.cities.length && wider?.cities
        ? { count: wider.cities, href: searchPath(withChange(params, { cities: [] })), text: "in the rest of India" }
        : params.exp && wider?.exp
          ? { count: wider.exp, href: searchPath(withChange(params, { exp: "" })), text: "at any experience" }
          : null;
    return (
      <Message
        title={`No ${subject ? `${subject.toLowerCase()} ` : ""}jobs ${placeOf(params)}`}
        action={widen ? <Link href={widen.href} className={outlineButton}>See all {n(widen.count)}</Link> : null}
      >
        {widen ? `There are ${n(widen.count)} ${widen.text}.` : "Try other words, or fewer of them."}
      </Message>
    );
  }

  // Signed out and every match is a signed-in job (TDD 4.2): the count and the sign-in card, no board named.
  if (found.results.length === 0 && !user) {
    return (
      <SignInCard title={`${n(total)} ${total === 1 ? "job matches" : "jobs match"}`} action={signInToSearch.bind(null, here)}>
        They are shown to people who sign in.
      </SignInCard>
    );
  }

  const linked = shareLinksEnabled();
  const ids = found.results.map((job) => job.id);
  // Signed in (Q5, TDD 4.4): the match the app has already worked out for these jobs, and what happened to each.
  // The match gets FITS_BUDGET_MS: a slower one is left off rather than hold the list (the swipe checks it anyway).
  const [fits, mine, connected] = user?.hasProfile
    ? await Promise.all([withinBudget(searchFits(user.id, ids, [...new Set(found.results.map((job) => job.source))])), myApplicationsFor(user.id, ids), connectedSites(user.id)])
    : user
      ? await Promise.all([null, myApplicationsFor(user.id, ids), connectedSites(user.id)])
      : [null, null, null];
  const hrefOf = (job: SearchResult) => (user ? `/jobs/${job.id}?back=${encodeURIComponent(searchPath(params))}` : linked ? `${jobPath({ id: job.id, title: job.title, company: { name: job.company } })}#sr` : null);
  const applyOf = (job: SearchResult) => (linked ? applyFromShare.bind(null, job.id) : null);
  const statusOf = (job: SearchResult) => {
    const application = mine?.get(job.id);
    if (application) {
      const meta = statusMeta(application.status);
      return <StatusLink status={{ label: meta.label, group: meta.group, href: `/applications/${application.applicationId}` }} className="lg:w-full" />;
    }
    // A board the agent doesn't apply on: the posting is where to apply (View details opens it), not a dead Apply.
    if (!job.applyable) return <p className="m-0 flex min-h-11 items-center type-meta text-muted-foreground">Apply on the posting</p>;
    if (!user) return undefined;
    // A Naukri job applies through the person's own Naukri account: without one connected, the card says so (as the
    // company pages do) and leads to Account, where it is connected, rather than an Apply the agent would block.
    if (SIGNED_IN_LISTED.includes(job.source) && !connected?.has(job.source)) {
      return (
        <Link href="/account" className="flex min-h-11 items-center type-meta text-muted-foreground underline decoration-1 underline-offset-4">
          Connect {boardLabel(job.source) ?? job.source} to apply
        </Link>
      );
    }
    // No profile yet: Apply starts with the resume, as the share page's Apply does.
    if (!user.hasProfile) {
      return (
        <Link href="/onboarding/resume" className="flex h-11 items-center justify-center rounded-full bg-inverse px-4 type-body font-semibold whitespace-nowrap text-inverse-foreground">
          Apply with agent
        </Link>
      );
    }
    // A job that doesn't match the profile has no Apply (owner, 27 Nov, as on the company pages): its reason instead.
    const fit = fits?.get(job.id);
    if (fit && !fit.matches && fit.reasons.length > 0) {
      return (
        <p className="m-0 flex min-h-11 items-center type-meta text-muted-foreground" title={fit.reasons.join(". ")}>
          {fit.reasons[0]}
        </p>
      );
    }
    return <SwipeApply jobId={job.id} />;
  };
  return (
    <>
      <h2 className="sr-only">{title}</h2>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 lg:gap-4">
        {found.results.map((job) => (
          <SearchCard key={job.id} job={job} href={hrefOf(job)} apply={applyOf(job)} score={fits?.get(job.id)?.score || null} status={statusOf(job)} />
        ))}
      </div>
      {!user && total > found.results.length ? (
        <SignInCard title={`See all ${n(total)} jobs`} action={signInToSearch.bind(null, here)}>
          Sign in to see every one, on every page.
        </SignInCard>
      ) : null}
      {user && found.lastPage > 1 ? (
        <div className="mt-4 flex min-h-11 items-center justify-between type-body">
          {found.page > 1 ? (
            <Link href={searchPath({ ...params, page: found.page - 1 })} className="underline decoration-1 underline-offset-4">
              Previous
            </Link>
          ) : (
            <span className="text-faint">Previous</span>
          )}
          <span className="text-muted-foreground">
            {found.page} of {found.lastPage}
          </span>
          {found.page < found.lastPage ? (
            <Link href={searchPath({ ...params, page: found.page + 1 })} className="underline decoration-1 underline-offset-4">
              Next
            </Link>
          ) : (
            <span className="text-faint">Next</span>
          )}
        </div>
      ) : null}
    </>
  );
}
