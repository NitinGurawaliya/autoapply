"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "cn";
import { useApplicationsSummary } from "@/components/applications-summary";
import { LogoMark } from "@/components/patterns/opening";
import { ProfileMenu } from "@/components/patterns/profile-menu";

// The top bar of the large-screen layout (design/desktop.html): the logo, the two places and the profile. It takes
// the place of the bottom tab bar from 1024 px up; below that it is not shown.
const TABS = [
  { href: "/feed", label: "Discover" },
  { href: "/applications", label: "Applications" },
];

export function DesktopNav() {
  const pathname = usePathname();
  const { waiting } = useApplicationsSummary();
  const count = waiting?.length ?? 0;

  return (
    <header className="fixed inset-x-0 top-0 z-40 hidden h-16 grid-cols-[1fr_auto_1fr] items-center border-b border-line bg-background px-8 lg:grid">
      <Link href="/feed" aria-label="Wingman, your feed" className="justify-self-start text-foreground">
        <LogoMark />
      </Link>
      <nav aria-label="Main" className="flex h-16 gap-8">
        {TABS.map((tab) => {
          const active = pathname.startsWith(tab.href);
          const badge = tab.href === "/applications" && count > 0;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex items-center gap-2 type-body no-underline",
                active ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {tab.label}
              {badge ? (
                <>
                  <span aria-hidden="true" className="type-meta font-semibold text-foreground tabular-nums">
                    {count}
                  </span>
                  <span className="sr-only">, {count} need you</span>
                </>
              ) : null}
            </Link>
          );
        })}
      </nav>
      <div className="flex justify-end">
        <ProfileMenu align="right" />
      </div>
    </header>
  );
}
