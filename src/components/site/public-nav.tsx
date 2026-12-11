import type { ReactNode } from "react";
import Link from "next/link";
import { cn } from "cn";
import { Logo, Wings } from "@/components/brand/logo";
import { companyPagesEnabled } from "@/lib/company-pages-gate";
import { searchPagesEnabled } from "@/lib/search-pages-gate";
import { PublicBack } from "./nav-trail";

// One top bar for the public pages (search, companies, a company, a job; owner, 12 Dec): the mark, home; Jobs and
// Companies, the one you are in filled; Sign in or Your feed. Under it, Back, named for where it goes (nav-trail.tsx).

export type PublicSection = "jobs" | "companies" | null;

export function PublicNav({
  section,
  signedIn,
  here,
  parent,
  extra,
}: {
  section: PublicSection;
  /** null while loading: no Sign in / Your feed yet. */
  signedIn: boolean | null;
  /** What this page is called, for the next page's Back ("Okta", "Companies starting with I"). */
  here?: string;
  /** Where Back goes when the person didn't come from another page here; null on a top-level page. */
  parent: { href: string; label: string } | null;
  /** More on the right, before Sign in (search's box toggle). */
  extra?: ReactNode;
}) {
  const sections = [
    ...(searchPagesEnabled() ? [{ id: "jobs" as const, href: "/search", label: "Jobs" }] : []),
    ...(companyPagesEnabled() ? [{ id: "companies" as const, href: "/companies", label: "Companies" }] : []),
  ];
  return (
    <>
      <header className="relative flex h-14 flex-none items-center gap-3">
        <Link href={signedIn ? "/feed" : "/"} aria-label={signedIn ? "Wingman, your feed" : "Wingman, home"} className="-ml-1 flex min-h-11 flex-none items-center px-1">
          <Wings size={28} className="lg:hidden" />
          <Logo height={26} className="hidden lg:block" />
        </Link>
        {sections.length > 1 ? (
          <nav aria-label="Browse" className="flex gap-0.5 rounded-control bg-sunk p-0.5 lg:ml-4">
            {sections.map((item) => (
              <Link
                key={item.id}
                href={item.href}
                aria-current={section === item.id ? "page" : undefined}
                className={cn(
                  "flex h-9 items-center rounded-tag px-3 type-body no-underline transition-[background-color,box-shadow,color] duration-200 ease-calm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  section === item.id ? "bg-surface font-semibold text-foreground shadow-lift" : "font-medium text-muted-foreground active:text-foreground hover:text-foreground",
                )}
              >
                {item.label}
              </Link>
            ))}
          </nav>
        ) : null}
        <span className="flex-1" />
        <div className="flex flex-none items-center gap-3">
          {extra}
          {signedIn === null ? null : (
            <Link href={signedIn ? "/feed" : "/sign-in"} className="flex min-h-11 items-center type-body whitespace-nowrap underline decoration-1 underline-offset-4">
              {signedIn ? "Your feed" : "Sign in"}
            </Link>
          )}
        </div>
      </header>
      <PublicBack here={here} parent={parent} />
    </>
  );
}
