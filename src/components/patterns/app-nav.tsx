"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "cn";
import { Icon } from "@/components/ui/icons";
import { WingmanFace } from "@/components/brand/face";
import { ProfileMenu } from "@/components/patterns/profile-menu";
import { useApplicationsSummary } from "@/components/applications-summary";

// The floating nav (owner, 12 Dec, previewed at /dev/nav): one top bar at every size. The app icon alone on the left
// with a soft shadow under it, the two places as a pill in the middle with the current one filled in ink, the profile
// on the right. Phones show the pill's icons only; from 1024 px the names come in beside them.
const TABS = [
  { href: "/feed", label: "Discover", icon: "card" as const },
  { href: "/applications", label: "Applications", icon: "list" as const },
];

type Size = "sm" | "lg";

type Props = {
  /** For /dev/nav: the page to show as current, and the waiting count; the app reads both itself. */
  current?: string;
  waitingCount?: number;
  /** "fixed" in the app; "static" in /dev/nav, so the bar sits in a frame. */
  placement?: "fixed" | "static";
  /** For /dev/nav: one size whatever the window; the app follows the window (phone under 1024 px). */
  size?: Size;
  /** For /dev/nav: stands in for the profile menu, which needs a signed-in user. */
  profile?: React.ReactNode;
};

const SIZES = {
  bar: { sm: "h-18 px-4", lg: "lg:h-22 lg:px-8", lgOnly: "h-22 px-8" },
  icon: { sm: "size-11", lg: "lg:size-13", lgOnly: "size-13" },
  tab: { sm: "size-11", lg: "lg:h-12 lg:w-auto lg:px-6 lg:type-body", lgOnly: "h-12 w-auto px-6 type-body" },
  label: { sm: "hidden", lg: "lg:inline", lgOnly: "inline" },
  badge: { sm: "absolute -top-0.5 -right-0.5 ring-2 ring-card", lg: "lg:static lg:ring-0", lgOnly: "static" },
};

/** The phone classes, the large ones, or both by window width when the size is not fixed. */
function pick(size: Size | undefined, part: keyof typeof SIZES) {
  const set = SIZES[part];
  if (size === "sm") return set.sm;
  if (size === "lg") return set.lgOnly;
  return cn(set.sm, set.lg);
}

export function AppNav({ current, waitingCount, placement = "fixed", size, profile }: Props) {
  const pathname = usePathname();
  const { waiting } = useApplicationsSummary();
  const count = waitingCount ?? waiting?.length ?? 0;
  const here = current ?? pathname;

  return (
    <header
      className={cn(
        placement === "fixed" ? "fixed inset-x-0 top-0 z-40 box-content pt-[env(safe-area-inset-top)]" : "relative",
        "grid grid-cols-[1fr_auto_1fr] items-center bg-background/90 backdrop-blur",
        pick(size, "bar"),
      )}
    >
      <Link
        href="/feed"
        aria-label="Wingman, your feed"
        className={cn("block justify-self-start overflow-hidden rounded-[28%] no-underline shadow-icon [&>*]:size-full!", pick(size, "icon"))}
      >
        <WingmanFace size={52} />
      </Link>

      <nav aria-label="Main" className="flex items-center gap-1 rounded-full bg-card p-1 shadow-lift">
        {TABS.map((tab) => {
          const active = here.startsWith(tab.href);
          const badge = tab.href === "/applications" && count > 0;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              aria-label={badge ? `${tab.label}, ${count} need you` : tab.label}
              className={cn(
                "relative flex items-center justify-center gap-2 rounded-full no-underline transition-colors active:scale-[0.98]",
                pick(size, "tab"),
                active ? "bg-foreground font-semibold text-background" : "font-medium text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon name={tab.icon} size={20} />
              <span aria-hidden="true" className={pick(size, "label")}>
                {tab.label}
              </span>
              {badge ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex h-4.5 min-w-4.5 items-center justify-center rounded-full px-1 text-xs leading-none font-semibold tabular-nums",
                    pick(size, "badge"),
                    active ? "bg-background text-foreground" : "bg-foreground text-background",
                  )}
                >
                  {count}
                </span>
              ) : null}
            </Link>
          );
        })}
      </nav>

      <div className="flex justify-end">{profile ?? <ProfileMenu align="right" />}</div>
    </header>
  );
}
