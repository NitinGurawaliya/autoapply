import type { ReactNode } from "react";
import Link from "next/link";
import { cn } from "cn";
import { Wings } from "@/components/brand/logo";
import { Skeleton } from "@/components/ui/eyebrow";
import { Icon } from "@/components/ui/icons";
import { CompanyMark } from "@/components/ui/marks";
import { DEFAULT_SEARCH } from "@/lib/search-url";
import { searchPath } from "@/lib/search-hubs";
import type { CompanyProfile } from "@/modules/jobs/company-profile";
import type { CompanyStats } from "@/modules/jobs/employer-pages";
import { StatusLink, type JobStatus } from "./job-cards";

// The company page, third drawing (design/companies-v2.html 1-4, owner's OK 11 Dec): a soft cover with the logo over its
// edge, three numbers, then Roles and About. Counts only from the employer's postings (TDD 4.3); the facts from Wikidata
// and the company's own site (4.2).

const n = (count: number) => count.toLocaleString("en-IN");

/** The cover, the logo over its edge, the name, one line of what and where, and the three numbers. */
export function CompanyHead({ name, logoUrl, tag, domain, stats }: { name: string; logoUrl: string | null; tag: ReactNode; domain: string | null; stats: ReactNode }) {
  return (
    <header>
      <div aria-hidden="true" className="relative -mx-5 h-24 overflow-hidden bg-sunk lg:mx-0 lg:h-37 lg:rounded-card">
        <Wings size={150} mono className="absolute -top-4.5 right-4.5 text-foreground opacity-[0.07] lg:-top-10 lg:right-15 lg:size-60" />
      </div>
      <div className="relative -mt-9 lg:-mt-11 lg:flex lg:items-end lg:gap-5 lg:px-10">
        <CompanyMark name={name} logoUrl={logoUrl} size={56} className="size-17 rounded-card shadow-lift ring-4 ring-background lg:size-24" />
        <div className="min-w-0 lg:flex-1 lg:pb-1">
          <h1 className="m-0 mt-3 type-heading break-words lg:mt-0 lg:type-hero">{name}</h1>
          <p className="m-0 mt-1 type-body text-muted-foreground">
            {tag}
            {domain ? (
              <a href={`https://${domain}`} target="_blank" rel="noopener nofollow" className="hidden text-muted-foreground underline decoration-1 underline-offset-4 lg:inline">
                {tag ? <span className="no-underline"> · </span> : null}
                {domain}
              </a>
            ) : null}
          </p>
        </div>
        <div className="mt-4 lg:mt-0 lg:w-105 lg:flex-none">{stats}</div>
      </div>
    </header>
  );
}

/** "IT services · Bengaluru": what the company does and where it is, whichever is known. */
export function tagOf(profile: CompanyProfile | null): string {
  return [profile?.industry ? sentence(profile.industry) : null, profile?.hq].filter(Boolean).join(" · ");
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Open roles, posted this week, years asked: the numbers that say how a company is hiring right now. */
export function StatsCard({ open, week, years }: { open: number; week: number | null; years: { low: number; high: number } | null }) {
  const cells: Array<{ value: ReactNode; label: string; up?: boolean }> = [{ value: n(open), label: open === 1 ? "open role" : "open roles" }];
  if (week) cells.push({ value: `+${n(week)}`, label: "this week", up: true });
  if (years) cells.push({ value: years.low === years.high ? `${years.low}` : `${years.low}–${years.high}`, label: "years asked" });
  return (
    <dl className="m-0 grid rounded-card bg-surface shadow-lift" style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }}>
      {cells.map((cell) => (
        <div key={cell.label} className="flex flex-col border-l border-line px-3.5 py-3 first:border-l-0">
          <dt className="order-2 type-meta text-muted-foreground">{cell.label}</dt>
          <dd className={cn("m-0 type-section", cell.up && "text-brand-text")}>{cell.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function StatsCardLoading({ open }: { open: number }) {
  return (
    <dl className="m-0 grid grid-cols-3 rounded-card bg-surface shadow-lift">
      <div className="flex flex-col px-3.5 py-3">
        <dt className="order-2 type-meta text-muted-foreground">{open === 1 ? "open role" : "open roles"}</dt>
        <dd className="m-0 type-section">{n(open)}</dd>
      </div>
      {[0, 1].map((cell) => (
        <div key={cell} className="flex flex-col justify-center gap-2 border-l border-line px-3.5 py-3">
          <Skeleton className="h-4.5 w-12" />
          <Skeleton className="h-3 w-16" />
        </div>
      ))}
    </dl>
  );
}

/** The match as a ring: the number in the middle, the arc as far round as the score. Grey under 60. */
export function MatchRing({ score }: { score: number }) {
  const length = 2 * Math.PI * 18;
  const low = score < 60;
  return (
    <span className="relative size-11 flex-none" aria-label={`${score} match`} role="img">
      <svg viewBox="0 0 44 44" className="size-11 -rotate-90" aria-hidden="true">
        <circle cx="22" cy="22" r="18" fill="none" strokeWidth="4" className="stroke-track" />
        <circle cx="22" cy="22" r="18" fill="none" strokeWidth="4" strokeLinecap="round" strokeDasharray={`${(length * Math.max(0, Math.min(100, score))) / 100} ${length}`} className={low ? "stroke-faint" : "stroke-primary"} />
      </svg>
      <b aria-hidden="true" className={cn("absolute inset-0 grid place-items-center type-meta font-semibold tabular-nums", low ? "text-muted-foreground" : "text-brand-text")}>
        {score}
      </b>
    </span>
  );
}

/**
 * One role, calm (board 1): the title, one line of where and how much experience (or why it doesn't fit), and on the
 * right the match ring, what already happened, or a way in. The whole card opens the job's page, where Apply is.
 */
export function RoleCard({
  title,
  href,
  facts,
  isNew,
  why,
  score,
  status,
  apply,
}: {
  title: string;
  href: string | null;
  facts: string;
  isNew: boolean;
  /** Why it doesn't fit, or why Apply would be refused: shown in place of the facts. */
  why: string | null;
  score: number | null;
  status: JobStatus | null;
  /** Only when the card has no page of its own to open (share pages off). */
  apply: (() => Promise<void>) | null;
}) {
  return (
    <li className="relative flex min-h-18 items-center gap-3.5 rounded-card bg-surface py-3.5 pr-3.5 pl-4 shadow-lift transition-transform duration-120 ease-calm has-[a.stretch:active]:scale-[0.99]">
      <div className="min-w-0 flex-1">
        <h3 className="m-0 truncate type-body font-semibold" title={title}>
          {href ? (
            <Link href={href} prefetch={false} className="stretch text-foreground no-underline after:absolute after:inset-0 after:rounded-card focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-ring">
              {title}
            </Link>
          ) : (
            title
          )}
        </h3>
        <p className="m-0 mt-0.5 truncate type-meta text-muted-foreground">
          {isNew && !why ? <span aria-label="New" className="mr-1.5 inline-block size-1.5 rounded-full bg-primary align-[2px]" /> : null}
          {why ?? facts}
        </p>
      </div>
      {status ? (
        <StatusLink status={status} className="relative h-9 w-auto px-3.5 type-meta" />
      ) : score != null ? (
        <MatchRing score={score} />
      ) : !href && apply ? (
        <form action={apply} className="relative">
          <button type="submit" className="h-9 rounded-full bg-inverse px-4 type-meta font-semibold text-inverse-foreground active:scale-[0.98]">
            Apply
          </button>
        </form>
      ) : href ? (
        <Icon name="chevronRight" size={16} className="flex-none text-faint" />
      ) : null}
    </li>
  );
}

const SIZE_WORDS: Record<string, string> = { "1-10": "1–10", "11-50": "11–50", "51-200": "51–200", "201-1K": "201–1,000", "1K-5K": "1,000–5,000", "5K-10K": "5,000–10,000", "10K+": "10,000+" };

function Card({ title, note, children }: { title: string; note?: string | null; children: ReactNode }) {
  return (
    <div className="mt-3 rounded-card bg-surface p-4 shadow-lift">
      <h2 className="m-0 flex items-baseline justify-between gap-3 type-body font-semibold">
        {title}
        {note ? <small className="type-meta font-normal text-muted-foreground">{note}</small> : null}
      </h2>
      {children}
    </div>
  );
}

const weekLabel = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/**
 * Who the company is and how it hires (board 2, and the right column on a large screen): a sentence, four facts, the
 * pace of its postings, the skills it asks for, the experience it wants and where. Signed in, the person's skills and
 * years are marked against them.
 */
export function AboutPanel({
  slug,
  name,
  profile,
  stats,
  mine,
}: {
  slug: string;
  name: string;
  profile: CompanyProfile | null;
  stats: CompanyStats;
  /** Signed in with a profile: their skills (the vocabulary's names) and years. */
  mine: { skills: Set<string>; years: number | null } | null;
}) {
  const facts = [
    profile?.founded ? { label: "Founded", value: String(profile.founded) } : null,
    profile?.size ? { label: "People", value: SIZE_WORDS[profile.size] ?? profile.size } : null,
    profile?.hq ? { label: "Headquarters", value: profile.hq } : null,
    profile?.listed ? { label: "Listed", value: profile.listed } : null,
    profile?.industry ? { label: "Industry", value: sentence(profile.industry) } : null,
  ]
    .filter((fact): fact is { label: string; value: string } => Boolean(fact))
    .slice(0, 4);
  const website = profile?.website?.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") ?? null;
  // Six weeks or more of its postings read: fewer would make a new source look like a burst of hiring.
  const pace = stats.pace.length >= 6 ? stats.pace : null;
  const top = Math.max(1, ...(pace ?? []).map((week) => week.n));
  const skills = stats.skills.slice(0, 7);
  const have = mine ? skills.filter((skill) => mine.skills.has(skill.name)).length : 0;
  const most = Math.max(1, ...stats.cities.map((city) => city.n));
  const SCALE = 15;
  const at = (years: number) => `${(Math.min(SCALE, Math.max(0, years)) / SCALE) * 100}%`;
  return (
    <div className="mt-5 lg:mt-0">
      {profile?.about || facts.length > 0 ? (
        <div className="lg:rounded-card lg:bg-surface lg:p-4 lg:shadow-lift">
          <h2 className="m-0 hidden type-body font-semibold lg:block">About</h2>
          {profile?.about ? <p className="m-0 type-body text-pretty lg:mt-2">{profile.about}</p> : null}
          {facts.length > 0 ? (
            <dl className="m-0 mt-3.5 grid grid-cols-2 gap-2">
              {facts.map((fact) => (
                <div key={fact.label} className="flex flex-col rounded-card bg-surface px-3.5 py-3 shadow-lift lg:bg-sunk lg:shadow-none">
                  <dt className="type-meta text-muted-foreground">{fact.label}</dt>
                  <dd className="m-0 mt-0.5 truncate type-body font-semibold" title={fact.value}>
                    {fact.value}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
          {website ? (
            <a href={`https://${website}`} target="_blank" rel="noopener nofollow" className="mt-3 inline-flex min-h-11 items-center gap-1.5 type-meta text-muted-foreground underline decoration-1 underline-offset-4 lg:hidden">
              {website}
            </a>
          ) : null}
        </div>
      ) : (
        <p className="m-0 type-body text-muted-foreground">What {name} posts, read from its open roles.</p>
      )}

      {pace ? (
        <Card title="Hiring pace" note="roles a week">
          <div className="mt-3.5 flex h-16 items-end gap-1.5" role="img" aria-label={`Roles posted each week: ${pace.map((week) => week.n).join(", ")}`}>
            {pace.map((week, index) => (
              <i key={week.week} className={cn("block flex-1 rounded-t-tag", index === pace.length - 1 ? "bg-primary" : "bg-sunk")} style={{ height: `${Math.max(4, (week.n / top) * 100)}%` }} />
            ))}
          </div>
          <div className="mt-1.5 flex justify-between type-meta text-muted-foreground">
            <span>From {weekLabel(pace[0]!.week)}</span>
            <span>Last 7 days</span>
          </div>
        </Card>
      ) : null}

      {skills.length > 0 ? (
        <Card title="Skills they ask for" note={mine && have > 0 ? `you have ${have} of ${skills.length}` : null}>
          <ul className="m-0 mt-3 flex list-none flex-wrap gap-1.5 p-0">
            {skills.map((skill) => {
              const yours = mine?.skills.has(skill.name) ?? false;
              return (
                <li key={skill.name} className={cn("inline-flex h-7.5 items-center gap-1 rounded-full px-3 type-meta", yours ? "bg-primary/12 font-semibold text-brand-text" : "bg-sunk text-muted-foreground")}>
                  {yours ? <Icon name="check" size={14} /> : null}
                  {skill.name}
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}

      {mine?.years != null && stats.years ? (
        <Card title="Experience" note={`you: ${Math.round(mine.years)} ${Math.round(mine.years) === 1 ? "year" : "years"}`}>
          <div className="relative mt-4.5 mb-2 h-2 rounded-full bg-sunk">
            <i className="absolute inset-y-0 block rounded-full bg-foreground" style={{ left: at(stats.years.low), width: `calc(${at(stats.years.high)} - ${at(stats.years.low)} + 8px)` }} />
            <em className="absolute -top-1.5 block size-5 -translate-x-1/2 rounded-full bg-primary ring-4 ring-surface" style={{ left: at(mine.years) }} aria-hidden="true" />
          </div>
          <div className="flex justify-between type-meta text-muted-foreground">
            <span>0</span>
            <span>
              {stats.years.low === stats.years.high ? stats.years.low : `${stats.years.low}–${stats.years.high}`} years asked
            </span>
            <span>{SCALE}+</span>
          </div>
        </Card>
      ) : null}

      {stats.cities.length > 0 ? (
        <Card title="Where" note={stats.cityCount > stats.cities.length ? `top ${stats.cities.length} of ${stats.cityCount} cities` : null}>
          <ul className="m-0 mt-2.5 flex list-none flex-col p-0">
            {stats.cities.map((city) => (
              <li key={city.key}>
                <Link
                  href={searchPath({ ...DEFAULT_SEARCH, employer: slug, cities: [city.key] })}
                  className="grid min-h-9 grid-cols-[92px_1fr_40px] items-center gap-2.5 type-body text-foreground no-underline active:opacity-70"
                >
                  <span className="truncate">{city.label}</span>
                  <span className="block h-1.5 overflow-hidden rounded-full bg-sunk">
                    <i className="block h-full rounded-full bg-foreground opacity-80" style={{ width: `${(city.n / most) * 100}%` }} />
                  </span>
                  <b className="text-right type-meta font-semibold tabular-nums">{n(city.n)}</b>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}

export function AboutPanelLoading() {
  return (
    <div className="mt-5 flex flex-col gap-3 lg:mt-0" aria-busy="true">
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-3/4" />
      <div className="mt-1 grid grid-cols-2 gap-2">
        {[0, 1, 2, 3].map((cell) => (
          <Skeleton key={cell} className="h-15 rounded-card" />
        ))}
      </div>
      <Skeleton className="h-36 rounded-card" />
    </div>
  );
}
