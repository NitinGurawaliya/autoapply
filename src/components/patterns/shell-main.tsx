"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "cn";
import { useShell } from "@/components/patterns/shell-context";

// The signed-in page column. A phone column everywhere; from 1024 px up, Discover and Applications get the two-column
// width of design/desktop.html (1080 px) under the top bar, and the pages under the profile get the same width with
// their names listed on the left (design/desktop-pages.html).
const WIDE = ["/feed", "/applications"];
const PAGES = [
  { href: "/account", label: "Account and data" },
  { href: "/answers", label: "Saved answers" },
  { href: "/gaps", label: "Fill your gaps" },
  { href: "/governance", label: "Governance" },
];

function under(pathname: string, path: string) {
  return pathname === path || pathname.startsWith(`${path}/`);
}

const item = "flex h-10 items-center rounded-control px-3 type-body text-muted-foreground no-underline outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

function PagesNav({ pathname }: { pathname: string }) {
  const shell = useShell();
  return (
    <nav aria-label="Your pages" className="sticky top-24 hidden flex-col gap-0.5 pl-2 lg:flex">
      {PAGES.map((page) => {
        const current = under(pathname, page.href);
        return (
          <Link key={page.href} href={page.href} aria-current={current ? "page" : undefined} className={cn(item, current && "border border-line bg-surface font-medium text-foreground")}>
            {page.label}
          </Link>
        );
      })}
      {shell?.search || shell?.companies ? <hr className="mx-3 my-3 border-0 border-t border-line" /> : null}
      {shell?.search ? (
        <Link href="/search" className={item}>
          Search jobs
        </Link>
      ) : null}
      {shell?.companies ? (
        <Link href="/companies" className={item}>
          Companies hiring
        </Link>
      ) : null}
    </nav>
  );
}

export function ShellMain({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const pages = PAGES.some((page) => under(pathname, page.href));
  const wide = pages || WIDE.some((path) => under(pathname, path));
  return (
    <main
      className={cn(
        "mx-auto flex min-h-dvh w-full max-w-120 flex-1 flex-col bg-background pt-[max(12px,env(safe-area-inset-top))] pb-[calc(82px+max(0px,env(safe-area-inset-bottom)-24px))] lg:pt-26 lg:pb-0",
        wide && "lg:max-w-270",
        pages && "lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:items-start lg:gap-11 lg:pb-16",
      )}
    >
      {pages ? (
        <>
          <PagesNav pathname={pathname} />
          <div className="flex min-w-0 flex-1 flex-col">{children}</div>
        </>
      ) : (
        children
      )}
    </main>
  );
}
