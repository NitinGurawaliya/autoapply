"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "cn";
import { Icon } from "@/components/ui/icons";
import { WingmanFace } from "@/components/brand/face";
import { ProfileMenu } from "@/components/patterns/profile-menu";
import { useApplicationsSummary } from "@/components/applications-summary";

// The floating nav (owner, 12 Dec, a proposal shown in /dev/ui first): the app icon alone on the left, the two places
// as a pill in the middle with the current one filled in ink, the profile on the right. Large screens get it as one
// top bar; phones keep the icon and the profile on top and the pill at the bottom, where the thumb is.
const TABS = [
  { href: "/feed", label: "Discover", icon: "card" as const },
  { href: "/applications", label: "Applications", icon: "list" as const },
];

type Props = {
  /** For /dev/ui: the page to show as current, and the waiting count; the app reads both itself. */
  current?: string;
  waitingCount?: number;
  /** "fixed" in the app; "static" in /dev/ui, so both bars sit in a frame. */
  placement?: "fixed" | "static";
  /** For /dev/ui: stands in for the profile menu, which needs a signed-in user. */
  profile?: React.ReactNode;
};

function Pill({ current, count, size }: { current: string; count: number; size: "sm" | "lg" }) {
  return (
    <nav aria-label="Main" className="flex items-center gap-1 rounded-full bg-card p-1 shadow-lift">
      {TABS.map((tab) => {
        const active = current.startsWith(tab.href);
        const badge = tab.href === "/applications" && count > 0;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative flex items-center gap-2 rounded-full no-underline transition-colors active:scale-[0.98]",
              size === "lg" ? "h-12 px-6 type-body" : "h-11 px-4 type-meta",
              active ? "bg-foreground font-semibold text-background" : "font-medium text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon name={tab.icon} size={20} />
            {tab.label}
            {badge ? (
              <>
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex h-4.5 min-w-4.5 items-center justify-center rounded-full px-1 text-xs leading-none font-semibold tabular-nums",
                    active ? "bg-background text-foreground" : "bg-foreground text-background",
                  )}
                >
                  {count}
                </span>
                <span className="sr-only">, {count} need you</span>
              </>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}

function AppIcon({ size }: { size: number }) {
  return (
    <Link href="/feed" aria-label="Wingman, your feed" className="rounded-[28%] no-underline shadow-lift">
      <WingmanFace size={size} />
    </Link>
  );
}

/** Large screens, 1024 px up: one floating bar. */
export function AppNavLarge({ current, waitingCount, placement = "fixed", profile }: Props) {
  const pathname = usePathname();
  const { waiting } = useApplicationsSummary();
  const count = waitingCount ?? waiting?.length ?? 0;
  return (
    <header
      className={cn(
        placement === "fixed" && "fixed inset-x-0 top-0 z-40 hidden lg:grid",
        placement === "static" && "grid",
        "h-22 grid-cols-[1fr_auto_1fr] items-center bg-background/90 px-8 backdrop-blur",
      )}
    >
      <div className="justify-self-start">
        <AppIcon size={52} />
      </div>
      <Pill current={current ?? pathname} count={count} size="lg" />
      <div className="flex justify-end">
        {profile ?? <ProfileMenu align="right" />}
      </div>
    </header>
  );
}

/** Phones and tablets, under 1024 px: the icon and profile on top, the pill floating at the bottom. */
export function AppNavSmall({ current, waitingCount, placement = "fixed", profile }: Props) {
  const pathname = usePathname();
  const { waiting } = useApplicationsSummary();
  const count = waitingCount ?? waiting?.length ?? 0;
  return (
    <>
      <header
        className={cn(
          placement === "fixed" && "fixed inset-x-0 top-0 z-40 lg:hidden",
          "flex items-center justify-between bg-background/90 px-4 py-3 backdrop-blur",
        )}
      >
        <AppIcon size={40} />
        {profile ?? <ProfileMenu align="right" />}
      </header>
      <div
        className={cn(
          placement === "fixed" && "fixed inset-x-0 bottom-0 z-40 lg:hidden",
          "flex justify-center px-4 pb-[max(16px,env(safe-area-inset-bottom))]",
        )}
      >
        <Pill current={current ?? pathname} count={count} size="sm" />
      </div>
    </>
  );
}

/** The app's phone nav: only the pill, floating at the bottom; each page already draws its own top bar with the profile. */
export function AppNavPill() {
  const pathname = usePathname();
  const { waiting } = useApplicationsSummary();
  return (
    <div className="fixed inset-x-0 bottom-0 z-40 flex justify-center px-4 pb-[max(16px,env(safe-area-inset-bottom))] lg:hidden">
      <Pill current={pathname} count={waiting?.length ?? 0} size="sm" />
    </div>
  );
}
