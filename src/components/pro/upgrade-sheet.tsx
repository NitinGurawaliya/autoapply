"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { cn } from "cn";
import { WingmanFace } from "@/components/brand/face";
import { LOGO, LOGO_ACCENT } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import { CompanyMark } from "@/components/ui/marks";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { PRO_PRICE, type MatchRow } from "@/modules/billing/price";
import rules from "../../../config/rules.json";
import { MatchList, MatchListSkeleton, SeeAllRow, useProMatches } from "./match-list";
import { rememberPendingApply, refillWords } from "./pending";

/** Pro's daily ceiling: the governance cap every plan stops at (config/rules.json). */
export const PRO_APPLIES_PER_DAY = rules.max_applications_per_day;

/** Why the sheet is open: a refused right swipe or a locked job (that job is the subject), the day's free ones used, or Account. */
export type UpgradeReason =
  | { kind: "swipe"; job: { id: string; title: string; company: string }; freePerDay: number }
  | { kind: "done"; freePerDay: number }
  | { kind: "account" };

/** The free refill time, kept current while on screen (a fact beside the ask, not a sales timer). */
export function useRefillWords(active: boolean) {
  const [words, setWords] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    const tick = () => setWords(refillWords());
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 30_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [active]);
  return words;
}

/** "53 more jobs match your resume today", the best four, and "See all 53" (design/pro.html 2 and 3). */
export function UnlockedJobs({ jobs, total, loading, onLock, more = true }: { jobs: MatchRow[]; total: number; loading: boolean; onLock: (job: MatchRow) => void; more?: boolean }) {
  if (loading) return <MatchListSkeleton />;
  if (total <= 0) return null;
  return (
    <>
      <h3 className="m-0 mt-5 mb-1 type-section">
        {total} {more ? "more " : ""}
        {total === 1 ? "job matches" : "jobs match"} your resume today
      </h3>
      <MatchList jobs={jobs.slice(0, 4)} onLock={onLock} />
      <SeeAllRow total={total} />
    </>
  );
}

/** The W mark alone, small, as the Pro plan's name carries it (design/journey.html, .plan .nm and the pass). */
export function ProMark({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden="true" className={cn("flex-none", className)}>
      <g fill="none" strokeWidth={14} strokeLinecap="round" strokeLinejoin="round">
        <path d={LOGO.left} className="stroke-current" />
        <path d={LOGO.right} style={{ stroke: LOGO_ACCENT }} />
      </g>
    </svg>
  );
}

/** Wingman says one line, its face beside it (design/journey.html .wsay). */
export function WingmanSays({ expression, children }: { expression: Parameters<typeof WingmanFace>[0]["expression"]; children: ReactNode }) {
  return (
    <p className="m-0 flex items-center gap-2.5 type-body text-muted-foreground">
      <WingmanFace expression={expression} size={30} />
      <span>{children}</span>
    </p>
  );
}

/** Free and Pro side by side; Pro outlined in ink. */
function Plans({ freePerDay }: { freePerDay: number }) {
  return (
    <div className="mt-1.5 grid grid-cols-2 gap-2.5">
      <div className="rounded-panel p-4 shadow-[inset_0_0_0_1px_var(--line-strong)]">
        <span className="type-meta text-muted-foreground">Free</span>
        <b className="mt-2 mb-0.5 block type-score font-semibold tabular-nums">{freePerDay || "–"}</b>
        <span className="type-meta text-muted-foreground">applications a day</span>
        <span className="mt-2.5 block type-body font-semibold">₹0</span>
      </div>
      <div className="rounded-panel p-4 shadow-[inset_0_0_0_2px_var(--foreground)]">
        <span className="flex items-center gap-1.5 type-body font-semibold">
          <ProMark />
          Pro
        </span>
        <b className="mt-2 mb-0.5 block type-score font-semibold tabular-nums">{PRO_APPLIES_PER_DAY}</b>
        <span className="type-meta text-muted-foreground">applications a day</span>
        <span className="mt-2.5 block type-body font-semibold">{PRO_PRICE} a month</span>
      </div>
    </div>
  );
}

/** The next best matches, three compact rows (design/journey.html .wait): what keeps going with Pro. */
function Waiting({ jobs }: { jobs: MatchRow[] }) {
  if (!jobs.length) return null;
  return (
    <ul className="m-0 mb-4 flex list-none flex-col gap-2 p-0">
      {jobs.slice(0, 3).map((job) => (
        <li key={job.id}>
          <Link href={`/jobs/${job.id}`} className="flex items-center gap-2.5 text-foreground no-underline">
            <CompanyMark name={job.company} logoUrl={job.logoUrl} size={36} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate type-body font-semibold leading-tight">{job.title}</span>
              <span className="truncate type-meta text-muted-foreground">
                {job.company} · {job.city}
              </span>
            </span>
            <span className="type-body font-semibold tabular-nums text-brand-text" aria-label={`${job.score} match`}>
              {job.score}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * Phase D, D9 (design/journey.html "Pro ask", personality-app.html 10): the ask, at the moment of intent only. Wingman
 * is sleepy, the free refill comes first, Free and Pro sit side by side with the same safety rules, and waiting for
 * 5:30 am is a real choice. "Keep applying with Pro" goes to the pay page (/pro), which opens checkout.
 */
export function UpgradeSheet({ open, onOpenChange, reason }: { open: boolean; onOpenChange: (open: boolean) => void; reason: UpgradeReason }) {
  const router = useRouter();
  const [going, setGoing] = useState(false);
  const matches = useProMatches(open);
  const refill = useRefillWords(open && reason.kind !== "account");
  // "5:30 am, in 6 h 12 m" → the time alone, for the button.
  const refillAt = refill?.split(",")[0] ?? null;
  const free = reason.kind === "account" ? 0 : reason.freePerDay;

  const subjectId = reason.kind === "swipe" ? reason.job.id : null;
  const waiting = (matches?.jobs ?? []).filter((job) => job.id !== subjectId);
  const title = reason.kind === "swipe" ? `${reason.job.company} can go now with Pro` : reason.kind === "done" ? "Keep applying today" : "Wingman Pro";
  const line =
    reason.kind === "account"
      ? `Up to ${PRO_APPLIES_PER_DAY} applications a day, every day.`
      : `You've used today's ${free}.${refill ? ` Free starts again at ${refill}.` : ""}`;

  function keepGoing() {
    if (reason.kind === "swipe") rememberPendingApply({ jobId: reason.job.id, title: reason.job.title, company: reason.job.company });
    setGoing(true);
    router.push("/pro");
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (going) return;
        onOpenChange(next);
      }}
    >
      <SheetContent className="px-5.5 pt-3 pb-[max(1.625rem,env(safe-area-inset-bottom))]">
        <div className="mt-4.5">
          {reason.kind === "account" ? (
            <WingmanSays expression="idle">Pro lets me send up to {PRO_APPLIES_PER_DAY} a day.</WingmanSays>
          ) : (
            <WingmanSays expression="sleepy">I&apos;ve done today&apos;s {free}. Pro lets me keep going.</WingmanSays>
          )}
        </div>
        <SheetTitle className="m-0 mt-4 mb-1.5 type-heading text-[1.5625rem] leading-[1.1] font-semibold">{title}</SheetTitle>
        <SheetDescription className="m-0 mb-4 type-body text-muted-foreground">{line}</SheetDescription>

        <Plans freePerDay={free} />
        <p className="m-0 mt-3.5 mb-3.5 type-meta text-muted-foreground">
          On both: jobs matched to your resume, your answers, and the same safety rules (at most 3 to one company a week).
        </p>
        {matches === undefined ? <MatchListSkeleton rows={2} /> : <Waiting jobs={waiting} />}

        <Button variant="primary" size="xl" className="w-full" disabled={going} onClick={keepGoing}>
          {going ? "Opening…" : "Keep applying with Pro"}
        </Button>
        <Button variant="quiet" size="text" className="w-full font-normal underline underline-offset-3" disabled={going} onClick={() => onOpenChange(false)}>
          {reason.kind === "account" ? "Not now" : refillAt ? `Wait for ${refillAt}` : "Wait for tomorrow"}
        </Button>
      </SheetContent>
    </Sheet>
  );
}
