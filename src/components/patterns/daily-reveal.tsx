"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { animate, motion, useReducedMotion } from "framer-motion";
import { WingmanFace } from "@/components/brand/face";
import { Button } from "@/components/ui/button";
import { CompanyMark } from "@/components/ui/marks";
import { duration, ease } from "@/lib/motion";
import { cn } from "@/lib/utils";
import type { DailyStats } from "@/modules/jobs";
import s from "./daily-reveal.module.css";

/** One of today's picks, as the reveal lists it. */
export type RevealPick = {
  id: string;
  company: string;
  logoUrl: string | null;
  title: string;
  board: string | null;
  place: string;
  /** "Fresher · ₹15L – ₹30L": the level and pay, when known. */
  level: string | null;
  reason: string;
  have: string[];
  /** The score's parts, points of max. */
  parts: Array<{ points: number; max: number }>;
  score: number;
};

const COLS = 10;
const ROWS = 13;
/** The best few under the count (journey: four). */
const SHOWN = 4;
const fmt = (n: number) => n.toLocaleString("en-IN");

// A fixed jitter, so the reading field is drawn the same every time.
function seeded(seed: number) {
  let state = seed;
  return () => (state = (state * 9301 + 49297) % 233280) / 233280;
}

/**
 * The count (Phase D, D4; `design/journey.html` "reveal"), played once a day before the cards: Wingman, wide-eyed, says
 * how many open jobs it checked; the number of jobs that fit today counts up; the best four follow, then Start swiping.
 * `full` (the first days) counts up slower. `onSeen` once shown; `onOpen(i)` with the pick to start the deck at.
 */
export function DailyReveal({
  picks,
  stats,
  full,
  onSeen,
  onOpen,
  note = "Swipe right and I'll do the form.",
}: {
  picks: RevealPick[];
  stats: DailyStats;
  full: boolean;
  onSeen: () => void;
  onOpen: (index: number) => void;
  /** The line under Start swiping; a guest's says the sign-in comes first (D5, docs/journey/TDD.md 5). */
  note?: string;
}) {
  const reduced = useReducedMotion();
  const fits = Math.max(stats.fits || 0, picks.length);
  const [shown, setShown] = useState(reduced ? fits : 0);
  const seen = useRef(false);
  const best = useMemo(() => picks.slice(0, SHOWN), [picks]);

  useEffect(() => {
    if (!seen.current) {
      seen.current = true;
      onSeen();
    }
    if (reduced) return;
    const run = animate(0, fits, { duration: full ? 1.4 : 0.8, ease: ease.calm, onUpdate: (v) => setShown(Math.round(v)) });
    return () => run.stop();
    // The count runs once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-5.5 pb-6" role="region" aria-label="Your matches today">
      <p className="m-0 mb-4 flex items-center gap-2.5 type-body text-muted-foreground">
        <WingmanFace expression="wow" size={30} />
        <span>Checked {fmt(stats.read)} open jobs.</span>
      </p>
      <p className={s.count} aria-hidden="true">
        {fmt(reduced ? fits : shown)}
      </p>
      <h1 className="m-0 mt-1 type-heading">
        <span className="sr-only">{fmt(fits)} </span>
        {fits === 1 ? "job fits you today" : "jobs fit you today"}
      </h1>
      <ul className="m-0 mt-4.5 flex list-none flex-col gap-2.5 p-0">
        {best.map((pick, i) => (
          <motion.li
            key={pick.id}
            initial={reduced ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: duration.word, ease: ease.calm, delay: 0.6 + i * 0.15 }}
          >
            <button
              type="button"
              onClick={() => onOpen(i)}
              aria-label={`${pick.title} at ${pick.company}, ${pick.score} match`}
              className="box-border flex w-full cursor-pointer items-center gap-3 rounded-card border-0 bg-surface p-3 text-left text-foreground shadow-lift"
            >
              <CompanyMark name={pick.company} logoUrl={pick.logoUrl} size={40} />
              <span className="min-w-0 flex-1">
                <b className="block truncate type-body leading-tight font-semibold">{pick.title}</b>
                <small className="block truncate type-meta text-muted-foreground">
                  {pick.company} · {pick.place}
                </small>
              </span>
              <span className="ml-auto type-section text-brand-text tabular-nums">{pick.score}</span>
            </button>
          </motion.li>
        ))}
      </ul>
      <div className="mt-auto flex flex-col gap-2 pt-6">
        <Button variant="primary" size="xl" className="w-full" onClick={() => onOpen(0)}>
          Start swiping
        </Button>
        <p className="m-0 text-center type-meta text-faint">{note}</p>
      </div>
    </div>
  );
}

/**
 * The agent reading (Phase R, R4): the feed's loading state while today's set is built (a user's first run after
 * onboarding, or the first open of a morning before the worker built it). The field of postings with the scan going
 * over it; when the deck streams in, the reveal takes over with the real numbers. No numbers here: nothing is counted yet.
 */
export function DailyReading() {
  const tiles = useMemo(() => {
    const rand = seeded(5);
    return Array.from({ length: COLS * ROWS }, (_, i) => {
      const row = Math.floor(i / COLS);
      return { i, row, left: (i % COLS) * 32 + 2 + (rand() - 0.5) * 3, top: row * 39 + (rand() - 0.5) * 3, fog: 0.3 + 0.7 * (row / (ROWS - 1)) };
    });
  }, []);
  return (
    <div className={s.reading} aria-busy="true" aria-label="Wingman is reading today’s jobs">
      <div className={s.readingWords}>
        <WingmanFace expression="read" size={48} className="mx-auto mb-3" />
        <p className="m-0 type-section">Reading open jobs in India…</p>
        <p className="m-0 mt-1 type-meta text-muted-foreground">I&apos;m picking today&apos;s jobs for you.</p>
      </div>
      <div className={s.scene}>
        <div className={cn(s.plane, s.readingPlane)} aria-hidden>
          {tiles.map((tile) => (
            <i key={tile.i} className={cn(s.tile, tile.row < 3 && s.far)} style={{ left: tile.left, top: tile.top, ["--fog" as string]: tile.fog.toFixed(2) }}>
              <span className={cn(s.initial, s.blank)} />
            </i>
          ))}
          <i className={cn(s.scan, s.scanLoop)} />
        </div>
      </div>
    </div>
  );
}
