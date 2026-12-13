"use client";

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useApplicationsSummary } from "@/components/applications-summary";
import { transition } from "@/lib/motion";

/**
 * Today's sent count in the top bar. It starts from the page's own count and follows the shell's poll
 * (components/applications-summary.tsx), so when the agent sends an application the number rolls up: the old one
 * leaves upwards and the new one comes up from below (owner, 21 Nov: "not just render the next number").
 */
export function SentCount({ initial }: { initial: number }) {
  const { sentToday } = useApplicationsSummary();
  const reduced = useReducedMotion();
  const value = sentToday ?? initial;
  return (
    <span className="relative inline-flex overflow-hidden tabular-nums">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={value}
          className="inline-block"
          initial={reduced ? { opacity: 0 } : { y: "100%", opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={reduced ? { opacity: 0 } : { y: "-100%", opacity: 0 }}
          transition={transition.count}
        >
          {value}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/**
 * The feed's usage pill (UsagePill in top-bar.tsx): today's sent count and, near the cap, what is left of it with a
 * small bar. `used` is the page's daily-cap count until the shell's poll returns its own (`usedToday`).
 */
export function LiveUsagePill({ sent, used: initialUsed, cap, pro }: { sent: number; used: number; cap: number; pro: boolean }) {
  const { usedToday } = useApplicationsSummary();
  const used = usedToday ?? initialUsed;
  const percent = cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 0;
  // Pro (design/journey.html `.pro .use`): "N sent today · Pro", no cap bar.
  const near = !pro && cap - used <= 5;
  return (
    <div
      data-daily-usage=""
      className="box-border flex h-8 items-center gap-2 rounded-control border border-line bg-surface px-2.5"
      title={used >= cap ? "Daily limit reached. It resets at midnight UTC." : undefined}
    >
      <span className="type-meta font-semibold">
        <SentCount initial={sent} />
        <span className="font-medium text-muted-foreground"> {near ? (used >= cap ? "sent · done for today" : `sent · ${cap - used} left`) : pro ? "sent today · Pro" : "sent today"}</span>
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
