import { searchPagesEnabled } from "@/lib/search-pages-gate";
import { companyPagesEnabled } from "@/lib/company-pages-gate";
import { AgentStatus } from "@/components/patterns/agent-status";
import { Suspense } from "react";
import Link from "next/link";
import { SentRow } from "@/components/patterns/application-row";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { boardLabel } from "@/lib/board-label";
import { db } from "@/lib/db";
import { feedHref, feedQuery } from "@/lib/feed-url";
import { dailySent, dailyUsage, loadRules } from "@/modules/governance";
import { planOf, proPlanOn } from "@/modules/billing";
import { dailyView, DEFAULT_FEED_DAYS, FEED_BOARDS, feedBoardsFor, hasSetToday, DEFAULT_PLACES, isDefaultFeed, listFeed, parseFeedFilters, TRACK_LABELS, tracksOf } from "@/modules/jobs";
import type { Track } from "@/modules/jobs";
import type { FeedFilters, FeedView } from "@/modules/jobs";
import { DailyUsage } from "@/components/daily-usage";
import { GapsLink } from "@/components/gaps-link";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/eyebrow";
import { Icon } from "@/components/ui/icons";
import { ChipGroup } from "@/components/patterns/chip-group";
import { EmptyState } from "@/components/patterns/content";
import { DeckEmptyArt } from "@/components/patterns/drawings";
import { DailyReading } from "@/components/patterns/daily-reveal";
import { JobCardSkeleton } from "@/components/patterns/job-card";
import { FeedTopBar } from "@/components/patterns/top-bar";
import { browseHref, parseBrowseFilters } from "@/lib/browse-url";
import { TRACKS } from "@/modules/jobs";
import { AllJobsList, AllJobsSkeleton, BrowseFilterSheet, BrowseSearch, FeedModeSwitch } from "./all-jobs";
import { FilterSheet } from "./filter-sheet";
import { SwipeDeck } from "./swipe-deck";
import { GuestFeed } from "./guest-feed";
import { PendingSend } from "./pending-send";
import { currentGuest, guestOnboardingEnabled } from "@/lib/guest";

// Every board the feed can serve (FEED_BOARDS: the apply boards, and Naukri with ENABLE_NAUKRI=1); each user's chips are
// the ones they can see (feedBoardsFor: Naukri once connected).
const FEED_DEFAULTS = { boards: FEED_BOARDS, places: DEFAULT_PLACES, days: DEFAULT_FEED_DAYS };

// In India and remote-from-India by default (T80); jobs abroad only when picked.
const COUNTRIES = [
  { id: "IN", label: "In India" },
  { id: "REMOTE", label: "Remote (open to India)" },
  { id: "US", label: "US" },
  { id: "OTHER", label: "Other countries" },
] as const;

const LEVELS = [
  { id: "any", label: "Any level" },
  { id: "fresher", label: "Fresher (0-1 yr)" },
  { id: "early", label: "Early career (0-2 yrs)" },
] as const;

const STAGE_OPTIONS = [
  { id: "startup", label: "Startup" },
  { id: "midsize", label: "Mid-size" },
  { id: "mnc", label: "MNC" },
] as const;

const EXPERIENCE = [
  { id: "", label: "Any experience" },
  { id: "3", label: "Up to 3 years" },
  { id: "5", label: "Up to 5 years" },
  { id: "10", label: "Up to 10 years" },
] as const;

const WINDOWS = [
  { id: "1", label: "Last day" },
  { id: "7", label: "Last 7 days" },
  { id: "30", label: "Last 30 days" },
  { id: String(DEFAULT_FEED_DAYS), label: "Any open job" },
] as const;

type Query = Record<string, string | string[] | undefined>;

/**
 * The All jobs list (Phase X, X3) is built but hidden for now (owner, 28 Nov): the feed itself shows every job, mixed
 * across boards. ALL_JOBS=1 brings back the Today's picks | All jobs switch and /feed?mode=all.
 */
const allJobsOn = () => process.env.ALL_JOBS === "1";

function one(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

/** The feed with one choice changed, written by lib/feed-url.ts like every other feed link. */
function href(current: FeedQuery, patch: Partial<FeedQuery>) {
  const next = { ...current, ...patch };
  return feedHref(
    {
      boards: next.boards,
      countries: next.countries,
      expMax: next.expMax ? Number(next.expMax) : null,
      days: Number(next.days),
      level: next.level as FeedFilters["level"],
      stages: next.stages,
      tracks: next.tracks,
    },
    FEED_DEFAULTS,
  );
}

function sameSet(a: string[], b: string[]) {
  return a.length === b.length && a.every((item) => b.includes(item));
}

/** Adds or removes one choice; none left means the default again. */
function flip(list: string[], id: string, fallback: string[]) {
  const next = list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
  return next.length === 0 ? fallback : next;
}

function toggle(list: string[], id: string, all: string[]) {
  if (list.length === all.length) return [id];
  const next = list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
  return next.length === 0 ? all : next;
}

type FeedQuery = { boards: string[]; countries: string[]; expMax: string; days: string; level: string; stages: string[]; tracks: string[] };
type ActiveFilter = { label: string; removeHref: string };

export default async function FeedPage({ searchParams }: { searchParams: Promise<Query> }) {
  const user = await getCurrentUser();
  if (!user) {
    // D5 guest feed (docs/journey/TDD.md 4.5 step 6): a guest's own matches in the same deck, read by the client through
    // /api/guest/matches and its limits. Anyone else signed out signs in.
    if (guestOnboardingEnabled() && (await currentGuest())) return <GuestFeed />;
    redirect("/sign-in");
  }
  if (!user.hasProfile) redirect("/onboarding/resume");
  const params = await searchParams;
  if (allJobsOn() && one(params.mode) === "all") return <AllJobs userId={user.id} params={params} />;
  const filters = parseFeedFilters({
    boards: one(params.boards),
    country: one(params.country),
    expMax: one(params.expMax),
    days: one(params.days),
    level: one(params.level),
    stage: one(params.stage),
    track: one(params.track),
  });
  const current: FeedQuery = {
    boards: filters.boards,
    countries: filters.countries,
    expMax: filters.expMax == null ? "" : String(filters.expMax),
    days: String(filters.days),
    level: filters.level,
    stages: filters.stages,
    tracks: filters.tracks,
  };
  // The user's own tracks, for the Track chips (the feed also shows the adjacent ones unless one is picked).
  // Whether today's set is built yet, read alongside (each round trip is ~250 ms; the page waits on both before it shows).
  // And the two answers "Two things, once" pre-fills when a guest's pending job is waiting in this tab (PendingSend).
  const [profile, setToday, two, feedBoards] = await Promise.all([
    db.profile.findUnique({ where: { userId: user.id }, select: { tracks: true, currentTitle: true, skills: true, experience: true } }),
    hasSetToday(user.id),
    db.answer.findMany({ where: { userId: user.id, key: { in: ["notice_period", "expected_ctc"] } }, select: { key: true, answer: true } }),
    feedBoardsFor(user.id),
  ]);
  const twoSaved = { notice_period: two.find((row) => row.key === "notice_period")?.answer ?? "", expected_ctc: two.find((row) => row.key === "expected_ctc")?.answer ?? "" };
  const myTracks = profile ? tracksOf(profile) : [];
  const BOARDS = feedBoards.map((id) => ({ id, label: boardLabel(id) ?? id }));

  // "Jobs you skipped": the left-swiped jobs, offered once the feed runs out (?view=skipped).
  const view: FeedView = one(params.view) === "skipped" ? "skipped" : "new";
  // The same minimal query as the feed's own URL, so a job page's Back returns to exactly this address.
  const filterQuery = feedQuery(filters, FEED_DEFAULTS);
  // "Keep going" after today's set (P7): the ranked list, carried in the deck's refills and job links.
  const rest = view === "new" && one(params.rest) === "1";
  const deckQuery = view === "skipped" ? [filterQuery, "view=skipped"].filter(Boolean).join("&") : rest ? [filterQuery, "rest=1"].filter(Boolean).join("&") : filterQuery;
  const mainHref = filterQuery ? `/feed?${filterQuery}` : "/feed";
  const skippedHref = `/feed?${[filterQuery, "view=skipped"].filter(Boolean).join("&")}`;

  // What is narrowing the feed right now, in plain words, and the link that drops each one.
  const active: ActiveFilter[] = [];
  if (BOARDS.length > 1 && current.boards.length < BOARDS.length) {
    active.push({
      label: BOARDS.filter((board) => current.boards.includes(board.id)).map((board) => board.label).join(", "),
      removeHref: href(current, { boards: BOARDS.map((board) => board.id) }),
    });
  }
  if (!sameSet(current.countries, DEFAULT_PLACES)) {
    active.push({
      label: COUNTRIES.filter((country) => current.countries.includes(country.id)).map((country) => country.label).join(", "),
      removeHref: href(current, { countries: DEFAULT_PLACES }),
    });
  }
  if (current.level !== "any") active.push({ label: LEVELS.find((level) => level.id === current.level)?.label ?? current.level, removeHref: href(current, { level: "any" }) });
  if (current.stages.length > 0) {
    active.push({
      label: STAGE_OPTIONS.filter((stage) => current.stages.includes(stage.id)).map((stage) => stage.label).join(", "),
      removeHref: href(current, { stages: [] }),
    });
  }
  if (current.tracks.length > 0) {
    active.push({ label: current.tracks.map((track) => TRACK_LABELS[track as Track] ?? track).join(", "), removeHref: href(current, { tracks: [] }) });
  }
  if (current.expMax) {
    active.push({
      label: EXPERIENCE.find((band) => band.id === current.expMax)?.label ?? `Up to ${current.expMax} years`,
      removeHref: href(current, { expMax: "" }),
    });
  }
  if (current.days !== String(DEFAULT_FEED_DAYS)) {
    active.push({
      label: WINDOWS.find((window) => window.id === current.days)?.label ?? `Last ${current.days} days`,
      removeHref: href(current, { days: String(DEFAULT_FEED_DAYS) }),
    });
  }

  const groups = (
    <>
      {BOARDS.length > 1 ? (
        <ChipGroup
          className="mt-4"
          legend="Job boards"
          options={BOARDS.map((board) => ({
            label: board.label,
            selected: current.boards.includes(board.id),
            href: href(current, { boards: toggle(current.boards, board.id, BOARDS.map((item) => item.id)) }),
          }))}
        />
      ) : null}
      <ChipGroup
        className="mt-4"
        legend="Location"
        options={COUNTRIES.map((country) => ({
          label: country.label,
          selected: current.countries.includes(country.id),
          href: href(current, { countries: flip(current.countries, country.id, DEFAULT_PLACES) }),
        }))}
      />
      <ChipGroup
        className="mt-4"
        legend="Level"
        options={LEVELS.map((level) => ({ label: level.label, selected: current.level === level.id, href: href(current, { level: level.id }) }))}
      />
      {myTracks.length > 1 ? (
        <ChipGroup
          className="mt-4"
          legend="Your fields"
          options={myTracks.map((track) => ({
            label: TRACK_LABELS[track as Track] ?? track,
            selected: current.tracks.includes(track),
            href: href(current, { tracks: flip(current.tracks, track, []) }),
          }))}
        />
      ) : null}
      <ChipGroup
        className="mt-4"
        legend="Company type"
        options={STAGE_OPTIONS.map((stage) => ({
          label: stage.label,
          selected: current.stages.includes(stage.id),
          href: href(current, { stages: flip(current.stages, stage.id, []) }),
        }))}
      />
      <ChipGroup
        className="mt-4"
        legend="Experience they ask for"
        options={EXPERIENCE.map((band) => ({
          key: band.id || "any",
          label: band.label,
          selected: current.expMax === band.id,
          href: href(current, { expMax: band.id }),
        }))}
      />
      <ChipGroup
        className="mt-4"
        legend="Posted"
        options={WINDOWS.map((window) => ({ label: window.label, selected: current.days === window.id, href: href(current, { days: window.id }) }))}
      />
    </>
  );
  const sheet = (opener: "icon" | "edit" | "widen") => (
    <FilterSheet opener={opener} activeCount={active.length} resetHref="/feed">
      {groups}
    </FilterSheet>
  );

  // While today's set is still to be built (a first run, or a morning before the worker built it), the wait shows the
  // agent reading the field (Phase R, R4); then the reveal plays. Otherwise the usual card skeleton.
  const reading = view === "new" && !rest && isDefaultFeed(filters) && !setToday;

  return (
    <>
      <PendingSend saved={twoSaved} />
      <FeedTopBar usage={<DailyUsage userId={user.id} />} filters={sheet("icon")} />
      <Suspense fallback={null}>
        <GapsLine userId={user.id} />
      </Suspense>
      {view === "new" && allJobsOn() ? <FeedModeSwitch mode="picks" picksHref={mainHref} allHref={searchPagesEnabled() ? "/search?sort=new" : undefined} /> : null}
      {view === "skipped" ? (
        <div className="flex items-center justify-between gap-3 px-5 pt-3 lg:max-w-110">
          <h1 className="m-0 type-heading">Jobs you skipped</h1>
          <Link href={mainHref} className="inline-flex min-h-11 flex-none items-center text-sm font-semibold underline decoration-1 underline-offset-4">
            Back to your feed
          </Link>
        </div>
      ) : null}
      {/* The top bar and filters need only the URL; the cards stream in when the feed is scored. */}
      <Suspense key={deckQuery} fallback={reading ? <DailyReading /> : <DeckSkeleton />}>
        <FeedDeck
          userId={user.id}
          filters={filters}
          view={view}
          rest={rest}
          active={active}
          query={deckQuery}
          mainHref={mainHref}
          skippedHref={skippedHref}
          editFilters={sheet("edit")}
          widenFilters={
            <>
              {sheet("widen")}
              {/* C6 (docs/companies/TDD.md 4.5): past the day's picks, the rest of the jobs and the companies hiring. */}
              {searchPagesEnabled() || companyPagesEnabled() ? (
                <div className="flex items-center justify-center gap-6">
                  {searchPagesEnabled() ? (
                    <Link href="/search" className="flex min-h-11 items-center type-body underline decoration-1 underline-offset-4">
                      Explore all jobs
                    </Link>
                  ) : null}
                  {companyPagesEnabled() ? (
                    <Link href="/companies" className="flex min-h-11 items-center type-body underline decoration-1 underline-offset-4">
                      Companies hiring
                    </Link>
                  ) : null}
                </div>
              ) : null}
            </>
          }
        />
      </Suspense>
    </>
  );
}

/** All jobs (Phase X, X3): the switch, the search and filters, and the list streamed in below them. */
async function AllJobs({ userId, params }: { userId: string; params: Query }) {
  const profile = await db.profile.findUnique({ where: { userId }, select: { tracks: true, currentTitle: true, skills: true, experience: true } });
  const myTracks = profile ? tracksOf(profile) : [];
  const filters = parseBrowseFilters(params, TRACKS);
  const page = Math.max(1, Number(one(params.page)) || 1);
  return (
    <>
      <FeedTopBar usage={<DailyUsage userId={userId} />} filters={<BrowseFilterSheet filters={filters} myTracks={myTracks} />} />
      <FeedModeSwitch mode="all" picksHref="/feed" />
      <BrowseSearch filters={filters} />
      <Suspense key={browseHref(filters, page)} fallback={<AllJobsSkeleton />}>
        <AllJobsList userId={userId} filters={filters} page={page} />
      </Suspense>
    </>
  );
}

async function GapsLine({ userId }: { userId: string }) {
  const link = await GapsLink({ userId });
  return link ? <div className="flex px-5 pt-2">{link}</div> : null;
}

function DeckSkeleton() {
  return (
    <div className="flex flex-1 flex-col justify-center gap-6 px-5 pb-2" aria-busy="true" aria-label="Loading jobs">
      <AgentStatus text="Finding your matches" className="mt-4 justify-center" />
      <JobCardSkeleton />
      <div className="flex items-center gap-2">
        <Skeleton className="h-12 flex-1 rounded-control" />
        <Skeleton className="h-12 flex-[2] rounded-control" />
      </div>
    </div>
  );
}

/** Phase B (docs/payments/TDD.md 5.2): a Free user's allowance today while Pro is switched on; null on Pro or off. */
async function freeAllowance(userId: string) {
  if (!proPlanOn()) return null;
  const [{ plan }, used] = await Promise.all([planOf(userId).catch(() => ({ plan: "free" as const })), dailyUsage(userId)]);
  return plan === "free" ? { perDay: loadRules().free_applies_per_day, used } : null;
}

async function FeedDeck({
  userId,
  filters,
  view,
  rest,
  active,
  query,
  mainHref,
  skippedHref,
  editFilters,
  widenFilters,
}: {
  userId: string;
  filters: FeedFilters;
  view: FeedView;
  rest: boolean;
  active: ActiveFilter[];
  query: string;
  mainHref: string;
  skippedHref: string;
  editFilters: React.ReactNode;
  widenFilters: React.ReactNode;
}) {
  // Today's set (P7) serves the default view only: no filter, not the skipped jobs, not "Keep going". No set (the switch
  // off, too few jobs to pick 12) means the ranked list as before.
  // The counts are read beside it: each trip to the database is ~250 ms from India.
  const [[daily, jobs], sentToday, inProgress, free] = await Promise.all([
    (view === "new" && !rest && isDefaultFeed(filters) ? dailyView(userId) : Promise.resolve(null)).then(async (set) => [set, set ? set.jobs : await listFeed(userId, filters, view)] as const),
    dailySent(userId),
    db.application.count({ where: { userId, status: { in: ["queued", "inspecting", "filling"] } } }),
    freeAllowance(userId),
  ]);
  // Inside the set the deck renders even with no card left: it offers the next batch or the end of the set.
  if (jobs.length > 0 || daily) {
    return <SwipeDeck jobs={jobs} query={query} view={view} mainHref={mainHref} skippedHref={skippedHref} stats={{ sentToday, inProgress }} widenFilters={widenFilters} daily={daily} free={free} aside={<Suspense fallback={null}><LastSent userId={userId} /></Suspense>} />;
  }

  if (view === "skipped") {
    return (
      <EmptyState
        art={<DeckEmptyArt />}
        title="No skipped jobs to look at"
        text="Jobs you skip wait here, in case you change your mind once your feed runs out."
        actions={
          <Link href={mainHref} className={buttonVariants({ variant: "primary", size: "xl", className: "w-full" })}>
            Back to your feed
          </Link>
        }
      />
    );
  }
  // The feed is empty: the jobs skipped earlier are the next thing worth a look (owner, 1 Nov).
  const skipped = (await listFeed(userId, filters, "skipped").catch(() => [])).length;
  const lookAgain =
    skipped > 0 ? (
      <Link href={skippedHref} className={buttonVariants({ variant: "line", size: "lg", className: "w-full" })}>
        Look at the {skipped} {skipped === 1 ? "job" : "jobs"} you skipped
      </Link>
    ) : null;

  if (active.length > 0) {
    return (
      <EmptyState
        art={<DeckEmptyArt />}
        title="No jobs match these filters"
        text={
          active.length > 1
            ? "Each one is fine on its own. Together they're very narrow, so try removing one."
            : "Try a wider search: more places, any experience, or any open job."
        }
        extra={active.map((filter) => (
          <a
            key={filter.label}
            href={filter.removeHref}
            aria-label={`Remove filter ${filter.label}`}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line-strong bg-surface pr-2.5 pl-3.5 type-meta font-medium text-foreground no-underline active:bg-sunk"
          >
            {filter.label}
            <Icon name="closeSmall" size={14} />
          </a>
        ))}
        actions={
          <>
            <a href="/feed" className={buttonVariants({ variant: "primary", size: "xl", className: "w-full" })}>
              Clear all filters
            </a>
            {editFilters}
            {lookAgain}
          </>
        }
      />
    );
  }
  // From 1024 px up (design/desktop.html) the last applications sent sit beside the message, so the page is not blank.
  return (
    <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[25rem_minmax(0,1fr)] lg:items-start lg:gap-16 lg:pt-10">
      <EmptyState
        art={<DeckEmptyArt />}
        title="No new jobs right now"
        text="New jobs arrive through the day. We'll let you know."
        actions={
          <>
            <Link href="/applications" className={buttonVariants({ variant: "primary", size: "xl", className: "w-full" })}>
              See my applications
            </Link>
            {lookAgain}
          </>
        }
      />
      <LastSent userId={userId} />
    </div>
  );
}

/** The five applications sent most recently, for the right column of an empty feed on a large screen. */
async function LastSent({ userId }: { userId: string }) {
  const sent = await db.application.findMany({
    where: { userId, status: "submitted" },
    orderBy: { submittedAt: "desc" },
    take: 5,
    select: { id: true, jobId: true, submittedAt: true },
  });
  if (sent.length === 0) return null;
  const jobs = await db.job.findMany({ where: { id: { in: sent.map((item) => item.jobId) } }, select: { id: true, title: true, company: { select: { name: true, logoUrl: true } } } });
  const day = (date: Date | null) => (date ? date.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" }) : "");
  return (
    <section aria-labelledby="last-sent" className="hidden min-w-0 flex-col lg:flex">
      <h2 id="last-sent" className="m-0 mb-4 type-section">
        Last sent
      </h2>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {sent.map((item) => {
          const job = jobs.find((entry) => entry.id === item.jobId);
          return <SentRow key={item.id} href={`/applications/${item.id}`} company={job?.company.name ?? "Unknown company"} logoUrl={job?.company.logoUrl} role={job?.title ?? "Application"} when={day(item.submittedAt)} />;
        })}
      </ul>
      <Link href="/applications" className="mt-4 inline-flex min-h-11 items-center self-start type-body font-medium underline decoration-1 underline-offset-4">
        All applications
      </Link>
    </section>
  );
}
