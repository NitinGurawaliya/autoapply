import type { ReactNode } from "react";
import Link from "next/link";
import { cn } from "cn";
import { Icon } from "@/components/ui/icons";
import { ProfileMenu } from "@/components/patterns/profile-menu";
import { SentCount } from "@/components/patterns/sent-count";

// The three top bars of the design. The 54 px phone status bar in the boards is the device's, so the page starts
// below the safe area instead.

/** Discover: profile on the left, then the daily usage pill and the filters button on the right. */
export function FeedTopBar({ usage, filters }: { usage: ReactNode; filters: ReactNode }) {
  return (
    // From 1024 px up the profile is in the top bar (desktop-nav.tsx), and these two sit in it, left of the profile.
    <header className="flex h-11 flex-none items-center gap-2.5 px-5 lg:fixed lg:top-0 lg:right-24 lg:z-50 lg:h-22 lg:px-0">
      <span className="flex lg:hidden">
        <ProfileMenu align="left" />
      </span>
      <div className="flex-1" />
      {usage}
      {filters}
    </header>
  );
}

/** "Applications": a big title with the profile on the right, and a line under it. */
export function TitleTopBar({ title, sub }: { title: string; sub?: ReactNode }) {
  return (
    <header className="flex flex-none flex-col gap-1 px-5">
      <div className="flex h-11 items-center">
        <h1 className="m-0 flex-1 type-heading">{title}</h1>
        <span className="flex lg:hidden">
          <ProfileMenu align="right" />
        </span>
      </div>
      {sub ? <span className="type-meta text-muted-foreground">{sub}</span> : null}
    </header>
  );
}

/** Detail pages: a back arrow and a short label. */
export function BackTopBar({ href, label, backLabel, className }: { href: string; label: string; backLabel: string; className?: string }) {
  return (
    <div className={cn("flex h-11 flex-none items-center gap-1 px-3", className)}>
      <Link href={href} aria-label={backLabel} className="flex size-11 items-center justify-center rounded-control text-foreground active:bg-sunk">
        <Icon name="back" size={22} />
      </Link>
      <span className="type-body font-medium">{label}</span>
    </div>
  );
}

/**
 * "18 sent today": what the agent has done today. The cap shows only as it comes near (5 or fewer left) or is reached,
 * so the header reads as the agent's work, not a quota (24 Oct, owner).
 */
/** "18 sent today": applications submitted today. Near the cap, what is left of it, counted like the daily-cap rule
 * (`used`: started today and not held back), with a small bar. */
export function UsagePill({ sent, used, cap }: { sent: number; used: number; cap: number }) {
  const percent = cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 0;
  const near = cap - used <= 5;
  return (
    <div
      data-daily-usage=""
      className="box-border flex h-8 items-center gap-2 rounded-control border border-line bg-surface px-2.5"
      title={used >= cap ? "Daily limit reached. It resets at midnight UTC." : undefined}
    >
      <span className="type-meta font-semibold">
        <SentCount initial={sent} />
        <span className="font-medium text-muted-foreground"> {near ? (used >= cap ? "sent · done for today" : `sent · ${cap - used} left`) : "sent today"}</span>
      </span>
      <span className="sr-only">{used >= cap ? ". Daily limit reached." : ""}</span>
      {near ? (
        <span aria-hidden="true" className="block h-1 w-8 overflow-hidden rounded-xs bg-track">
          <span className="block h-full bg-bar transition-[width] duration-400 ease-calm" style={{ width: `${percent}%` }} />
        </span>
      ) : null}
    </div>
  );
}
