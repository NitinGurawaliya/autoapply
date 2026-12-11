"use client";

import type { ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { WingmanFace, type Expression } from "@/components/brand/face";
import { duration, ease } from "@/lib/motion";
import { cn } from "@/lib/utils";

/**
 * The onboarding's shared pieces as `design/journey.html` draws them (Phase D, D4): Wingman's line above each screen's
 * heading, the thin progress across the top, and the ink tick beside a promise or a fact found.
 */

/** Hello, resume, reading, this is you, the count: where each screen sits in the journey. */
const STEPS = ["hello", "resume", "reading", "you", "reveal"] as const;
export type JourneyStep = (typeof STEPS)[number];

/** The thin line across the top (journey `.pg`): ink on the sunk fill, growing step by step. */
export function JourneyProgress({ step }: { step: JourneyStep }) {
  const value = ((STEPS.indexOf(step) + 1) / STEPS.length) * 100;
  const reduced = useReducedMotion();
  return (
    <div className="mx-6 mt-1.5 h-0.75 flex-none overflow-hidden rounded-tag bg-sunk" role="progressbar" aria-label="Getting started" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value)}>
      <motion.i
        className="block h-full bg-foreground"
        initial={false}
        animate={{ width: `${value}%` }}
        transition={reduced ? { duration: 0 } : { duration: duration.segmentSlow * 1.5, ease: ease.calm }}
      />
    </div>
  );
}

/** Wingman speaking, one line beside its face (journey `.wsay`): one expression per screen. */
export function WingmanLine({ expression = "idle", children, className }: { expression?: Expression; children: ReactNode; className?: string }) {
  return (
    <p className={cn("m-0 mb-4 flex items-center gap-2.5 type-body text-muted-foreground", className)}>
      <WingmanFace expression={expression} size={30} />
      <span>{children}</span>
    </p>
  );
}

/** The ink tick (journey `.ok`); `waiting` draws it empty, for a fact not found yet. */
export function Tick({ waiting = false, className }: { waiting?: boolean; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "box-border grid size-4.5 flex-none place-items-center rounded-[50%] transition-colors duration-300",
        waiting ? "bg-track text-transparent" : "bg-inverse text-inverse-foreground",
        className,
      )}
    >
      <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2.5 6.2 5 8.6l4.6-5.2" />
      </svg>
    </span>
  );
}
