"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Icon } from "@/components/ui/icons";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { PRO_PER_DAY, PRO_PRICE, type MatchRow } from "@/modules/billing/price";
import { openCheckout } from "./checkout";
import { MatchList, MatchListSkeleton, SeeAllRow, useProMatches } from "./match-list";
import { rememberPendingApply, refillWords } from "./pending";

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

/**
 * Phase B, B6 (docs/payments/TDD.md 5.2, design/pro.html 2): the ask, at the moment of intent only. The jobs Pro
 * unlocks are the main content; the price, the button, the risk and the free refill time stay pinned at the bottom.
 */
export function UpgradeSheet({ open, onOpenChange, reason }: { open: boolean; onOpenChange: (open: boolean) => void; reason: UpgradeReason }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A job locked in the list, made the subject; null shows the reason the sheet opened with.
  const [locked, setLocked] = useState<{ id: string; title: string; company: string } | null>(null);
  const matches = useProMatches(open);
  const refill = useRefillWords(open && reason.kind !== "account");
  const shown: UpgradeReason = locked ? { kind: "swipe", job: locked, freePerDay: reason.kind === "account" ? 0 : reason.freePerDay } : reason;

  async function upgrade() {
    setBusy(true);
    setError("");
    const result = await openCheckout();
    if (result.ok) return;
    setBusy(false);
    if (result.kind === "already_pro") window.location.reload();
    else setError(result.message);
  }

  // A locked job in the list becomes the subject: it is the one Pro sends first after paying.
  function lock(job: MatchRow) {
    rememberPendingApply({ jobId: job.id, title: job.title, company: job.company });
    setLocked({ id: job.id, title: job.title, company: job.company });
  }

  const subjectId = shown.kind === "swipe" ? shown.job.id : null;
  const jobs = (matches?.jobs ?? []).filter((job) => job.id !== subjectId);
  const total = matches ? matches.total - (subjectId && matches.jobs.some((job) => job.id === subjectId) ? 1 : 0) : 0;
  const title = shown.kind === "swipe" ? "This one can go now with Pro" : shown.kind === "done" ? "Keep applying today" : "Apply to every job you want";
  const line =
    shown.kind === "swipe"
      ? `${shown.freePerDay ? `Today's ${shown.freePerDay} free applications are used. ` : ""}With Pro, ${shown.job.title} at ${shown.job.company} goes out now.`
      : shown.kind === "done"
        ? `Your ${shown.freePerDay} free applications for today are used. With Pro, every right swipe goes out.`
        : "No daily limit: every right swipe goes out, every day.";

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (!next) setLocked(null);
        onOpenChange(next);
      }}
    >
      <SheetContent className="pb-0">
        <SheetTitle className="m-0 mt-4 type-heading">{title}</SheetTitle>
        <SheetDescription className="m-0 mt-2 type-body text-muted-foreground">{line}</SheetDescription>
        {matches !== null ? <UnlockedJobs jobs={jobs} total={total} loading={matches === undefined} onLock={lock} more={shown.kind !== "account"} /> : null}

        <div className="sticky bottom-0 -mx-5 mt-3 border-t border-line bg-surface px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <div className="flex items-baseline justify-between">
            <span>
              <span className="type-section">{PRO_PRICE}</span>
              <span className="type-body"> a month</span>
            </span>
            {PRO_PER_DAY ? <span className="type-meta text-muted-foreground">About {PRO_PER_DAY} a day</span> : null}
          </div>
          {error ? <FieldError className="mt-2">{error}</FieldError> : null}
          <Button variant="primary" size="xl" className="mt-3 w-full" disabled={busy} onClick={() => void upgrade()}>
            {busy ? "Opening checkout…" : `Get Pro — ${PRO_PRICE}/month`}
          </Button>
          <p className="m-0 mt-2 text-center type-meta text-muted-foreground">Renews monthly at {PRO_PRICE}. Cancel anytime; Pro stays until the date you paid for.</p>
          <Button variant="quiet" size="text" className="w-full" disabled={busy} onClick={() => onOpenChange(false)}>
            Not now
          </Button>
          {reason.kind !== "account" && refill ? (
            <p className="m-0 flex items-center justify-center gap-1.5 type-meta text-muted-foreground">
              <Icon name="clock" size={16} />
              {reason.freePerDay} more free at {refill}
            </p>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
