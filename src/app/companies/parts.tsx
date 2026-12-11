import type { ReactNode } from "react";
import Link from "next/link";
import { cn } from "cn";
import { Icon } from "@/components/ui/icons";
import { CompanyMark } from "@/components/ui/marks";
export { JsonLd } from "@/components/patterns/json-ld";
import type { DepartmentId } from "@/lib/department";
import { LETTERS, type DirectoryRow, type EmployerFilters, type HiringRow as HiringRowData } from "@/modules/jobs/employer-pages";

// The company pages' parts (design/companies.html, Phase W5): public, outside the signed-in shell.

/** The letter a name key starts with, as shown: "a" → "A", "0" → "#". */
export const letterLabel = (letter: string) => (letter === "0" ? "#" : letter.toUpperCase());

/** "Companies >" above a title, one tap back up. */
export function Crumbs() {
  return (
    <nav aria-label="Breadcrumb" className="mt-1 flex min-h-11 items-center gap-1">
      <Link href="/companies" className="type-meta text-muted-foreground underline decoration-1 underline-offset-4">
        Companies
      </Link>
      <Icon name="chevronRight" size={14} className="text-faint" />
    </nav>
  );
}

const ALL_LETTERS = [...LETTERS, "0"];

/** A to Z and # as a grid of tiles (the directory, design/companies-v2.html 5): a letter with no company is grey text. */
export function LetterGrid({ counts }: { counts: Array<{ letter: string; count: number }> }) {
  const has = new Set(counts.filter((row) => row.count > 0).map((row) => row.letter));
  return (
    <nav aria-label="Companies by letter" className="mt-3 grid grid-cols-9 gap-1.5 lg:grid-cols-[repeat(27,minmax(0,1fr))]">
      {["0", ...LETTERS].map((letter) =>
        has.has(letter) ? (
          <Link
            key={letter}
            href={`/companies/browse/${letter}`}
            className="flex aspect-square items-center justify-center rounded-control bg-surface type-body font-semibold shadow-lift transition-transform active:scale-[0.97] active:bg-sunk"
          >
            {letterLabel(letter)}
          </Link>
        ) : (
          <span key={letter} aria-hidden="true" className="flex aspect-square items-center justify-center type-body text-faint">
            {letterLabel(letter)}
          </span>
        ),
      )}
    </nav>
  );
}

/**
 * A strip to hop letters (a letter page, design/companies-v2.html 7): on a phone the eight letters around this one, on
 * a large screen all of them; the open one filled.
 */
export function LetterStrip({ counts, current }: { counts: Array<{ letter: string; count: number }>; current: string }) {
  const has = new Set(counts.filter((row) => row.count > 0).map((row) => row.letter));
  const at = Math.max(0, ALL_LETTERS.indexOf(current));
  const from = Math.min(Math.max(0, at - 3), ALL_LETTERS.length - 8);
  return (
    <nav aria-label="Companies by letter" className="mt-4 flex gap-1.5 lg:mt-6 lg:grid lg:grid-cols-[repeat(27,minmax(0,1fr))]">
      {ALL_LETTERS.map((letter, i) => {
        const near = i >= from && i < from + 8;
        const shape = cn("h-10 flex-1 items-center justify-center rounded-control type-body font-semibold lg:flex", near ? "flex" : "hidden");
        return has.has(letter) ? (
          <Link
            key={letter}
            href={`/companies/browse/${letter}`}
            aria-current={letter === current ? "page" : undefined}
            className={cn(shape, letter === current ? "bg-inverse text-inverse-foreground" : "bg-surface shadow-lift active:bg-sunk")}
          >
            {letterLabel(letter)}
          </Link>
        ) : (
          <span key={letter} aria-hidden="true" className={cn(shape, "font-normal text-faint")}>
            {letterLabel(letter)}
          </span>
        );
      })}
    </nav>
  );
}

/** Who is hiring the most (design/companies-v2.html 5): a row of cards that scrolls sideways, this week's count in orange. */
export function HiringRow({ rows }: { rows: HiringRowData[] }) {
  return (
    <ul className="-mx-5 m-0 mt-3 flex list-none snap-x snap-mandatory scroll-px-5 gap-2.5 overflow-x-auto px-5 pt-0.5 pb-3 [scrollbar-width:none] lg:mx-0 lg:grid lg:grid-cols-6 lg:overflow-visible lg:px-0">
      {rows.map((row) => (
        <li key={row.slug} className="w-38 flex-none snap-start lg:w-auto">
          <Link href={`/companies/${row.slug}`} className="flex h-full flex-col gap-2.5 rounded-card bg-surface p-3.5 shadow-lift transition-transform active:scale-[0.98]">
            <CompanyMark name={row.name} logoUrl={row.logoUrl} size={44} />
            <span className="flex min-w-0 flex-col">
              <span className="truncate type-body font-semibold" title={row.name}>
                {row.name}
              </span>
              <span className="type-meta text-muted-foreground">{row.jobs.toLocaleString("en-IN")} roles</span>
            </span>
            {row.week > 0 ? (
              <span className="mt-auto self-start rounded-full bg-primary/15 px-2 py-0.5 type-meta font-semibold text-brand-text">
                +{row.week.toLocaleString("en-IN")} this week
              </span>
            ) : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Companies in one card, rows split by hairlines: logo, name, open jobs. `columns`: three columns on a large screen. */
export function DirectoryRows({ rows, className, columns }: { rows: DirectoryRow[]; className?: string; columns?: boolean }) {
  return (
    <ul className={cn("m-0 list-none rounded-card bg-surface px-3.5 py-0 shadow-lift", columns && "lg:columns-3 lg:gap-8 lg:px-5", className)}>
      {rows.map((row) => (
        <li key={row.slug} className="border-t border-line first:border-t-0 lg:break-inside-avoid">
          <Link href={`/companies/${row.slug}`} className="flex min-h-14 items-center gap-3 py-2 active:opacity-70">
            <CompanyMark name={row.name} logoUrl={row.logoUrl} size={36} />
            <span className="min-w-0 flex-1 truncate type-body" title={row.name}>
              {row.name}
            </span>
            <span className="flex-none type-meta text-muted-foreground tabular-nums">{row.jobs.toLocaleString("en-IN")}</span>
            <Icon name="chevronRight" size={16} className="flex-none text-faint" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** "In India 38": a heading with its count. */
export function CountHeading({ children, count }: { children: ReactNode; count: number }) {
  return (
    <h2 className="m-0 mb-3 flex items-baseline justify-between gap-2 type-section">
      {children}
      <span className="type-label text-muted-foreground">{count.toLocaleString("en-IN")} {count === 1 ? "role" : "roles"}</span>
    </h2>
  );
}

/** The address of a company page with its search and department (and a page number past the first). */
export function companyHref(slug: string, filters: EmployerFilters, page = 1): string {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.department) params.set("f", filters.department);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return `/companies/${slug}${query ? `?${query}` : ""}`;
}

/**
 * The department chips with their counts (a filter, so they are pills, the selected one filled) and a search of this
 * company's jobs. Plain links and a GET form: they work without scripts and a filtered page has its own address.
 */
export function Filters({
  slug,
  name,
  departments,
  all,
  filters,
  forYou,
}: {
  slug: string;
  name: string;
  departments: Array<{ id: DepartmentId; label: string; count: number }>;
  all: number;
  filters: EmployerFilters;
  /** Signed in with matches (C5): "For you" leads the chips and is the page's default view; All is then ?view=all. */
  forYou?: { count: number; selected: boolean } | null;
}) {
  const chip = (selected: boolean) =>
    cn(
      "inline-flex h-9 flex-none items-center gap-1.5 rounded-full px-3.5 type-body whitespace-nowrap transition-transform duration-120 ease-calm active:scale-[0.98]",
      selected ? "bg-inverse text-inverse-foreground" : "bg-surface text-foreground shadow-lift",
    );
  const allSelected = !filters.department && !forYou?.selected;
  const allHref = companyHref(slug, { ...filters, department: null }) + (forYou && !filters.q ? "?view=all" : forYou ? "&view=all" : "");
  return (
    <div className="mt-5 flex flex-col gap-3 lg:mt-0 lg:flex-row lg:items-start lg:justify-between lg:gap-4">
      <nav aria-label="Departments" className="-mx-5 -my-2 flex gap-2 overflow-x-auto px-5 py-2 [scrollbar-width:none] lg:-mx-2 lg:min-w-0 lg:flex-1 lg:px-2">
        {forYou ? (
          <Link href={`/companies/${slug}`} className={chip(forYou.selected)} aria-current={forYou.selected ? "true" : undefined}>
            For you <span className={cn("type-meta", forYou.selected ? "opacity-70" : "text-muted-foreground")}>{forYou.count.toLocaleString("en-IN")}</span>
          </Link>
        ) : null}
        <Link href={allHref} className={chip(allSelected)} aria-current={allSelected ? "true" : undefined}>
          All <span className={cn("type-meta", allSelected ? "opacity-70" : "text-muted-foreground")}>{all.toLocaleString("en-IN")}</span>
        </Link>
        {departments.map((department) => (
          <Link key={department.id} href={companyHref(slug, { ...filters, department: department.id })} className={chip(filters.department === department.id)} aria-current={filters.department === department.id ? "true" : undefined}>
            {department.label} <span className={cn("type-meta", filters.department === department.id ? "opacity-70" : "text-muted-foreground")}>{department.count.toLocaleString("en-IN")}</span>
          </Link>
        ))}
      </nav>
      <form method="get" action={`/companies/${slug}`} role="search" className="relative flex-none lg:w-72">
        {filters.department ? <input type="hidden" name="f" value={filters.department} /> : null}
        <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-faint" />
        <input
          type="search"
          name="q"
          defaultValue={filters.q}
          maxLength={80}
          placeholder={`Search ${name} jobs`}
          aria-label={`Search ${name} jobs`}
          enterKeyHint="search"
          className="h-11 w-full rounded-control bg-surface pr-4 pl-11 type-body text-foreground shadow-lift placeholder:text-faint focus-visible:outline-2 focus-visible:outline-ring"
        />
      </form>
    </div>
  );
}

/** Previous and next page links under a list (`href` gives each page's address); nothing for one page. */
export function Pager({ href, page, pages }: { href: (page: number) => string; page: number; pages: number }) {
  if (pages <= 1) return null;
  return (
    <div className="mt-4 flex items-center justify-between">
      {page > 1 ? (
        <Link href={href(page - 1)} className="flex min-h-11 items-center type-body underline decoration-1 underline-offset-4">
          Previous page
        </Link>
      ) : (
        <span />
      )}
      <span className="type-meta text-muted-foreground tabular-nums">
        {page} of {pages}
      </span>
      {page < pages ? (
        <Link href={href(page + 1)} className="flex min-h-11 items-center type-body underline decoration-1 underline-offset-4">
          Next page
        </Link>
      ) : (
        <span />
      )}
    </div>
  );
}
