import type { ReactNode } from "react";
import Link from "next/link";
import { cn } from "cn";
import { CompanyMark } from "@/components/ui/marks";
import { daysSince, postedLabel } from "@/lib/job-facts";
import { companyPagesEnabled } from "@/lib/company-pages-gate";
import { searchPath } from "@/lib/search-hubs";
import { EXP_BANDS, withChange, type SearchParams } from "@/lib/search-url";
import { cityLabel } from "@/modules/jobs/cities";
import type { FacetOption, SearchResult } from "@/modules/jobs/search";
import { ApplyButton } from "./client";

// The search page's parts (design/search.html, Phase Q4): plain lists with counts, the two rows of choices, the cards.

const n = (count: number) => count.toLocaleString("en-IN");
const linkText = "underline decoration-line-strong decoration-1 underline-offset-4";

/** A section's heading on the front page. */
export function Section({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn("mt-9", className)}>
      <h2 className="m-0 mb-3.5 type-section">{title}</h2>
      {children}
    </section>
  );
}

/** "What do you work in?": a field per tile, its name and count. */
export function FieldTiles({ fields }: { fields: FacetOption[] }) {
  return (
    <ul className="m-0 grid list-none grid-cols-2 gap-2.5 p-0 lg:grid-cols-4 lg:gap-3">
      {fields.map((field) => (
        <li key={field.key}>
          <Link
            href={searchPath({ ...EMPTY, field: field.key as SearchParams["field"] })}
            className="flex h-full flex-col gap-0.5 rounded-card bg-surface p-4 ring-1 ring-line transition-transform duration-120 ease-calm active:scale-[0.98]"
          >
            <span className="type-body font-semibold">{field.label}</span>
            <span className="type-body text-muted-foreground">{n(field.count)} jobs</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Rows split by hairlines: a name and its open roles. */
export function CountList({ rows }: { rows: Array<{ label: string; count: number; href: string }> }) {
  return (
    <ul className="m-0 list-none p-0">
      {rows.map((row) => (
        <li key={row.href} className="border-b border-line">
          <Link href={row.href} className="flex min-h-12 items-center justify-between gap-4 py-3 type-body">
            <span className={cn("min-w-0 truncate", linkText)} title={row.label}>
              {row.label} jobs
            </span>
            <span className="flex-none text-muted-foreground">{n(row.count)} open roles</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Plain links with a count after each. */
export function LinkList({ rows }: { rows: Array<{ label: string; count: number; href: string }> }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {rows.map((row) => (
        <li key={row.href}>
          <Link href={row.href} className="inline-flex min-h-9 items-baseline gap-2 type-body">
            <span className={linkText}>{row.label}</span>
            <span className="type-meta text-muted-foreground">{n(row.count)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export const EMPTY: SearchParams = { q: "", cities: [], exp: "", field: "", role: "", employer: "", days: 0, pay: false, remote: false, sort: "best", page: 1 };

// The cities a list offers, in this order (design/search.html 2); a city chosen from elsewhere joins them.
const CITY_ROW = ["bengaluru", "hyderabad", "pune", "delhi-ncr", "mumbai", "chennai", "remote"];

/** One row of cities (one at a time), then one of experience: links, so each choice has its own address. */
export function Choices({ params }: { params: SearchParams }) {
  const current = params.cities.length === 1 ? params.cities[0] : null;
  const cities = current && !CITY_ROW.includes(current) ? [current, ...CITY_ROW] : CITY_ROW;
  const chip = (on: boolean) =>
    cn(
      "inline-flex h-10 flex-none items-center rounded-full px-4 type-body whitespace-nowrap transition-transform duration-120 ease-calm active:scale-[0.98]",
      on ? "bg-inverse font-medium text-inverse-foreground" : "bg-surface ring-1 ring-input",
    );
  const seg = (on: boolean) => cn("inline-flex h-9 flex-none items-center rounded-full px-3.5 type-body whitespace-nowrap", on ? "bg-inverse font-medium text-inverse-foreground" : "text-muted-foreground");
  return (
    <>
      <nav aria-label="Cities" className="-mx-5 mt-5 flex gap-2 overflow-x-auto px-5 [scrollbar-width:none] lg:mx-0 lg:mt-6 lg:flex-wrap lg:overflow-visible lg:px-0">
        <Link href={searchPath(withChange(params, { cities: [] }))} className={chip(params.cities.length === 0)} aria-current={params.cities.length === 0 ? "true" : undefined}>
          All of India
        </Link>
        {cities.map((key) => (
          <Link key={key} href={searchPath(withChange(params, { cities: [key] }))} className={chip(current === key)} aria-current={current === key ? "true" : undefined}>
            {cityLabel(key) ?? key}
          </Link>
        ))}
      </nav>
      <nav aria-label="Experience" className="-mx-5 mt-2.5 flex overflow-x-auto px-5 [scrollbar-width:none] lg:mx-0 lg:mt-3 lg:px-0">
        <div className="inline-flex flex-none rounded-full p-1 ring-1 ring-line-strong">
          <Link href={searchPath(withChange(params, { exp: "" }))} className={seg(!params.exp)} aria-current={!params.exp ? "true" : undefined}>
            Any experience
          </Link>
          {EXP_BANDS.map((band) => (
            <Link key={band.key} href={searchPath(withChange(params, { exp: band.key }))} className={seg(params.exp === band.key)} aria-current={params.exp === band.key ? "true" : undefined}>
              {band.label}
            </Link>
          ))}
        </div>
      </nav>
    </>
  );
}

const MODE: Record<string, string> = { remote: "Remote", hybrid: "Hybrid", onsite: "In office" };

/** Experience, work mode and place: whichever the posting gives. */
function tagsOf(job: SearchResult): string[] {
  const years = job.experienceMin == null ? null : job.experienceMin <= 0 ? "Fresher" : `${job.experienceMin}+ yrs`;
  const city = job.cities.find((key) => key !== "remote");
  const place = city ? cityLabel(city) : job.location.split(/[,;|]/)[0]?.trim() || null;
  const mode = MODE[job.remoteType] ?? null;
  // A remote job whose place reads "Remote" too ("Remote - IND") says it once.
  return [years, mode, place && !(mode === "Remote" && /^remote\b/i.test(place)) ? place : null].filter((tag): tag is string => Boolean(tag));
}

/**
 * A job (design/search.html 2): logo, company, New (or the signed-in person's match), the role, three tags, two lines of
 * the posting, skills and when, then View details and Apply with agent.
 */
export function SearchCard({ job, href, apply, score, status }: { job: SearchResult; href: string | null; apply: (() => Promise<void>) | null; score?: number | null; status?: ReactNode }) {
  const isNew = daysSince(job.postedAt) <= 3;
  return (
    <article className="flex flex-col gap-3 rounded-card bg-surface p-4 ring-1 ring-line">
      <div className="flex items-start gap-3">
        <CompanyMark name={job.company} logoUrl={job.logoUrl} size={44} tone="subtle" />
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between gap-2">
            {job.employerSlug && companyPagesEnabled() ? (
              // C6: the company's page, who it is and its other roles.
              <Link href={`/companies/${job.employerSlug}`} prefetch={false} className="relative z-10 truncate type-body font-medium text-foreground no-underline hover:underline hover:underline-offset-4" title={job.company}>
                {job.company}
              </Link>
            ) : (
              <span className="truncate type-body font-medium" title={job.company}>
                {job.company}
              </span>
            )}
            {score != null ? (
              <span className="flex flex-none items-baseline gap-1">
                <span className="type-section text-brand-text tabular-nums">{score}</span>
                <span className="type-meta text-muted-foreground">match</span>
              </span>
            ) : isNew ? (
              <span className="flex h-5.5 flex-none items-center rounded-tag bg-sunk px-2 type-meta font-medium">New</span>
            ) : null}
          </div>
          <h3 className="m-0 mt-0.5 line-clamp-2 type-section" title={job.title}>
            {job.title}
          </h3>
        </div>
      </div>
      {tagsOf(job).length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {tagsOf(job).map((tag) => (
            <span key={tag} className="inline-flex h-7 items-center rounded-tag bg-sunk px-2.5 type-meta">
              {tag}
            </span>
          ))}
        </div>
      ) : null}
      {job.snippet ? <p className="m-0 line-clamp-2 type-body text-muted-foreground">{job.snippet}</p> : null}
      <div className="flex justify-between gap-3 type-meta text-muted-foreground">
        <span className="min-w-0 truncate">{job.skills.slice(0, 3).join(", ")}</span>
        <span className="flex-none">{postedLabel(daysSince(job.postedAt))}</span>
      </div>
      <div className="mt-auto grid grid-cols-2 gap-2.5">
        {href ? (
          <Link href={href} prefetch={false} className="flex h-11 items-center justify-center rounded-full type-body font-semibold ring-1 ring-line-strong transition-transform duration-120 ease-calm active:scale-[0.98]">
            View details
          </Link>
        ) : (
          <span />
        )}
        {status ?? (apply ? (
          <form action={apply}>
            <ApplyButton />
          </form>
        ) : null)}
      </div>
    </article>
  );
}

/** The sign-in card that ends a signed-out list (design/search.html 2), or stands for it when every match is private. */
export function SignInCard({ title, children, action }: { title: string; children: ReactNode; action: () => Promise<void> }) {
  return (
    <div className="mt-4 rounded-card bg-surface p-5 shadow-lift lg:flex lg:items-center lg:gap-6">
      <div className="flex-1">
        <h2 className="m-0 type-section">{title}</h2>
        <p className="m-0 mt-1 type-body text-muted-foreground">{children}</p>
      </div>
      <form action={action}>
        <button
          type="submit"
          className="mt-4 flex h-13 w-full items-center justify-center rounded-control bg-primary px-6 type-section text-primary-foreground transition-transform duration-120 ease-calm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:scale-[0.98] lg:mt-0 lg:w-auto"
        >
          Continue with Google
        </button>
      </form>
    </div>
  );
}

/** A centred message with one way out: no results, could not load, the limit. */
export function Message({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mt-12 flex flex-col items-center gap-1.5 text-center" role="status">
      <h2 className="m-0 type-heading">{title}</h2>
      {children ? <p className="m-0 type-body text-muted-foreground">{children}</p> : null}
      {action ? <div className="mt-4 w-full max-w-80">{action}</div> : null}
    </div>
  );
}

export const outlineButton =
  "flex h-13 w-full items-center justify-center rounded-control px-6 type-section ring-1 ring-input transition-transform duration-120 ease-calm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:scale-[0.98]";
