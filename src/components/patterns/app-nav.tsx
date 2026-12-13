"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { cn } from "cn";
import { AccentPill } from "@/components/ui/chip";
import { Icon } from "@/components/ui/icons";
import { WingmanFace } from "@/components/brand/face";
import { ProfileMenu } from "@/components/patterns/profile-menu";
import { useApplicationsSummary } from "@/components/applications-summary";
import { useWingmanSays, type Say } from "@/components/wingman-says";
import { duration, ease } from "@/lib/motion";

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
  const says = useWingmanSays();

  return (
    <header
      className={cn(
        placement === "fixed" ? "fixed inset-x-0 top-0 z-40 box-content pt-[env(safe-area-inset-top)]" : "relative",
        "grid grid-cols-[1fr_auto_1fr] items-center bg-background/90 backdrop-blur",
        pick(size, "bar"),
      )}
    >
      {/* The icon is Wingman: after a swipe its face reacts and its words come out of it in a bubble (owner, 12 Dec). */}
      <div className="relative justify-self-start">
        <Link
          href="/feed"
          aria-label="Wingman, your feed"
          className={cn("block overflow-hidden rounded-[28%] no-underline shadow-icon [&>*]:size-full!", pick(size, "icon"))}
        >
          <WingmanFace size={52} expression={says?.expression ?? "idle"} />
        </Link>
        <SaysBubble says={says} />
      </div>

      <nav aria-label="Main" className="flex items-center gap-1 rounded-full bg-card p-1 shadow-lift">
        {TABS.map((tab) => {
          const active = here.startsWith(tab.href);
          const badge = tab.href === "/applications" && count > 0;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              aria-label={badge ? `${tab.label}, ${count} ${count === 1 ? "needs" : "need"} you` : tab.label}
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

/**
 * Wingman's words under the app icon: a paper bubble with its tail on the icon, the line, the stage or reason under it,
 * and the application's link. "Needs you" in lime, "Didn't go through" dashed. Announced politely; still under reduced
 * motion (the face still changes).
 */
function SaysBubble({ says }: { says: Say | null }) {
  const still = useReducedMotion();
  const spoken = says ? [says.tone === "needs" ? "Needs you." : null, says.text, says.detail].filter(Boolean).join(" ") : "";
  return (
    <>
      <p role="status" aria-live="polite" className="sr-only">
        {spoken}
      </p>
      <AnimatePresence>
        {says ? (
          <motion.div
            key={says.key}
            data-wingman-says={says.expression}
            initial={still ? false : { opacity: 0, y: -6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={still ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, y: -6, scale: 0.96 }}
            transition={{ duration: duration.toast, ease: ease.calm }}
            style={{ transformOrigin: "22px 0" }}
            className={cn(
              "pointer-events-none absolute top-full left-0 z-50 mt-3 box-border flex w-max max-w-[min(22rem,calc(100vw-2rem))] items-center gap-3 rounded-panel border bg-surface px-3.5 py-2.5 text-foreground shadow-lift",
              says.tone === "failed" ? "border-dashed border-dash" : "border-transparent",
            )}
          >
            {/* The bubble lets taps through to the page under it; only its link takes them. The tail points at the icon. */}
            <span aria-hidden="true" className="absolute -top-1.5 left-4 size-3 rotate-45 bg-surface" />
            <span className="relative flex min-w-0 flex-col gap-px">
              <span className="flex min-w-0 items-center gap-2 type-body font-medium">
                <span className="truncate">{says.text}</span>
                {says.tone === "needs" ? <AccentPill className="h-6 flex-none px-2 text-xs">Needs you</AccentPill> : null}
              </span>
              {says.detail ? <span className="truncate type-meta text-muted-foreground">{says.detail}</span> : null}
            </span>
            {says.href && says.action ? (
              <Link href={says.href} className="pointer-events-auto relative flex-none type-meta font-semibold text-foreground underline decoration-1 underline-offset-4">
                {says.action}
              </Link>
            ) : null}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
