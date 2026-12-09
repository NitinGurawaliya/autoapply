"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/ui/icons";
import { CompanyMark } from "@/components/ui/marks";
import { Skeleton } from "@/components/ui/eyebrow";
import type { MatchRow } from "@/modules/billing/price";

export type Matches = { total: number; jobs: MatchRow[] };

// One fetch per page view: the sheet, the end card and a reopened sheet share it.
let pending: Promise<Matches | null> | null = null;

function loadMatches(): Promise<Matches | null> {
  pending ??= fetch("/api/billing/matches", { cache: "no-store" })
    .then((response) => (response.ok ? (response.json() as Promise<Matches>) : null))
    .catch(() => null)
    .then((value) => {
      if (!value) pending = null; // a failure is tried again next time
      return value;
    });
  return pending;
}

/** The jobs Pro unlocks (docs/payments/TDD.md 5.2); undefined while loading, null when they couldn't be read. */
export function useProMatches(active: boolean, initial?: Matches) {
  const [matches, setMatches] = useState<Matches | null | undefined>(initial);
  useEffect(() => {
    if (!active || initial) return;
    let live = true;
    void loadMatches().then((value) => {
      if (live) setMatches(value);
    });
    return () => {
      live = false;
    };
  }, [active, initial]);
  return matches;
}

/**
 * Phase B, B6 (design/pro.html 2, 3, 3b): the jobs Pro unlocks, fully readable, ranked by fit. Only applying is locked:
 * a row opens the job as everywhere else, its lock opens the ask.
 */
export function MatchList({ jobs, onLock }: { jobs: MatchRow[]; onLock: (job: MatchRow) => void }) {
  return (
    <ul className="m-0 list-none p-0">
      {jobs.map((job, index) => (
        <li key={job.id} className={index > 0 ? "flex items-center gap-3 border-t border-line" : "flex items-center gap-3"}>
          <Link href={`/jobs/${job.id}`} className="flex min-w-0 flex-1 items-center gap-3 py-2.5 text-foreground no-underline">
            <CompanyMark name={job.company} logoUrl={job.logoUrl} size={40} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[15px] leading-snug font-semibold">{job.title}</span>
              <span className="truncate type-meta text-muted-foreground">
                {job.company} · {job.city}
              </span>
              {job.reason ? <span className="truncate text-[13px] leading-normal">{job.reason}</span> : null}
            </span>
          </Link>
          <span className="flex flex-none items-center">
            <span className="text-[17px] font-semibold tabular-nums text-brand-text" aria-label={`${job.score} match`}>
              {job.score}
            </span>
            <button
              type="button"
              onClick={() => onLock(job)}
              aria-label={`Apply to ${job.title} at ${job.company} with Pro`}
              className="flex size-9 items-center justify-center rounded-control border-0 bg-transparent text-muted-foreground active:bg-sunk"
            >
              <Icon name="lock" size={16} />
            </button>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function MatchListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="flex flex-col" aria-busy="true" aria-label="Loading the jobs that match you">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-3 py-2.5">
          <Skeleton className="size-10 flex-none rounded-control" />
          <span className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
          </span>
        </div>
      ))}
    </div>
  );
}

/** "See all 53": the row under the four, to the full ranked list. */
export function SeeAllRow({ total }: { total: number }) {
  return (
    <Link href="/feed/matches" className="flex h-11 items-center justify-between border-t border-line type-body text-foreground no-underline">
      <span>See all {total}</span>
      <Icon name="back" size={18} className="rotate-180 text-muted-foreground" />
    </Link>
  );
}
