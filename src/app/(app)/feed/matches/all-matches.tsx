"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, buttonVariants } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { BackTopBar } from "@/components/patterns/top-bar";
import { openCheckout } from "@/components/pro/checkout";
import { MatchList, type Matches } from "@/components/pro/match-list";
import { rememberPendingApply } from "@/components/pro/pending";
import { UpgradeSheet } from "@/components/pro/upgrade-sheet";
import { PRO_PER_DAY, PRO_PRICE, type MatchRow } from "@/modules/billing/price";

/** The full ranked list Pro unlocks (design/pro.html 3b): a row opens the job, its lock opens the ask about it. */
export function AllMatches({ matches, freePerDay }: { matches: Matches; freePerDay: number }) {
  const router = useRouter();
  const [locked, setLocked] = useState<MatchRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function upgrade() {
    setBusy(true);
    setError("");
    const result = await openCheckout();
    if (result.ok) return;
    setBusy(false);
    if (result.kind === "already_pro") router.push("/feed");
    else setError(result.message);
  }

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-120 flex-1 flex-col">
      <BackTopBar href="/feed" label="" backLabel="Back to your jobs" />
      <div className="flex-1 px-5">
        {matches.total > 0 ? (
          <>
            <h1 className="m-0 type-heading">
              {matches.total} {matches.total === 1 ? "job matches" : "jobs match"} your resume
            </h1>
            <p className="m-0 mt-1.5 mb-2 type-body text-muted-foreground">Ranked by how well they fit. With Pro, swipe right and they go out.</p>
            <MatchList
              jobs={matches.jobs}
              onLock={(job) => {
                rememberPendingApply({ jobId: job.id, title: job.title, company: job.company });
                setLocked(job);
              }}
            />
            {matches.total > matches.jobs.length ? (
              <p className="m-0 border-t border-line py-3 type-meta text-muted-foreground">And {matches.total - matches.jobs.length} more in your feed.</p>
            ) : null}
          </>
        ) : (
          <div className="py-10">
            <h1 className="m-0 type-heading">No more matches right now</h1>
            <p className="m-0 mt-2 type-body text-muted-foreground">New jobs land through the day. Your feed shows them as they come.</p>
            <Link href="/feed" className={buttonVariants({ variant: "line", size: "lg", className: "mt-6 w-full" })}>
              Back to your jobs
            </Link>
          </div>
        )}
      </div>
      {matches.total > 0 ? (
        <div className="sticky bottom-[calc(82px+max(0px,env(safe-area-inset-bottom)-24px))] z-10 bg-background lg:bottom-0 flex-none border-t border-line px-5 pt-3 pb-4">
          {PRO_PER_DAY ? <p className="m-0 text-center type-meta text-muted-foreground">About {PRO_PER_DAY} a day</p> : null}
          {error ? <FieldError className="mt-2">{error}</FieldError> : null}
          <Button variant="primary" size="xl" className="mt-2 w-full" disabled={busy} onClick={() => void upgrade()}>
            {busy ? "Opening checkout…" : `Get Pro — ${PRO_PRICE}/month`}
          </Button>
        </div>
      ) : null}
      {locked ? (
        <UpgradeSheet
          open
          onOpenChange={(next) => {
            if (!next) setLocked(null);
          }}
          reason={{ kind: "swipe", job: { id: locked.id, title: locked.title, company: locked.company }, freePerDay }}
        />
      ) : null}
    </div>
  );
}
