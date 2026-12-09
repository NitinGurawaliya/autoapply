"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { cn } from "cn";
import { Button, buttonVariants } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Icon } from "@/components/ui/icons";
import { openCheckout } from "@/components/pro/checkout";
import { clearPendingApply, readPendingApply, type PendingApply } from "@/components/pro/pending";
import { useRouter } from "next/navigation";
import { PRO_PRICE, shortDate } from "@/modules/billing/price";
import type { BillingView } from "@/modules/billing/manage";

export type ReturnState = "active" | "pending" | "failed" | "closed";

const POLL_MS = 3000;
const POLL_FOR_MS = 3 * 60 * 1000;

/** The round mark: ink with a check once Pro, a dashed outline when nothing went through (CLAUDE.md, status). */
function Mark({ done }: { done: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-14 items-center justify-center rounded-full",
        done ? "bg-foreground text-background" : "border-[1.5px] border-dashed border-line-strong text-muted-foreground",
      )}
    >
      <Icon name={done ? "check" : "info"} size={26} />
    </span>
  );
}

export function ProReturn({ initial, view: initialView }: { initial: ReturnState; view: BillingView }) {
  const [state, setState] = useState(initial);
  const [view, setView] = useState(initialView);
  const [stillWaiting, setStillWaiting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The job the refused swipe wanted (TDD 5.2, step 6): Pro's first application, one tap away.
  const [pending, setPending] = useState<PendingApply | null>(null);
  const [sending, setSending] = useState(false);
  const router = useRouter();
  // Read after the first paint (sessionStorage is the browser's), in a timer so the effect itself sets no state.
  useEffect(() => {
    const timer = window.setTimeout(() => setPending(readPendingApply()), 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function sendPending(job: PendingApply) {
    setSending(true);
    setError("");
    try {
      const response = await fetch("/api/swipes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: job.jobId, direction: "right" }),
      });
      const body = (await response.json().catch(() => ({}))) as { applicationId?: string; error?: string };
      if (response.ok || (response.status === 409 && body.error === "already_swiped")) {
        clearPendingApply();
        router.push(body.applicationId ? `/applications/${body.applicationId}` : "/applications");
        return;
      }
      throw new Error(response.status === 402 ? "Pro isn't active yet. Give it a moment and try again." : "Couldn't send it. Find it in your feed and swipe right.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn't send it. Try again.");
      setSending(false);
    }
  }

  // A UPI mandate or a slow card: read the plan again until the bank answers (the webhook does the work).
  useEffect(() => {
    if (state !== "pending") return;
    const started = Date.now();
    let stopped = false;
    const timer = setInterval(async () => {
      if (stopped) return;
      if (Date.now() - started > POLL_FOR_MS) {
        setStillWaiting(true);
        clearInterval(timer);
        return;
      }
      try {
        const response = await fetch("/api/billing", { cache: "no-store" });
        if (!response.ok) return;
        const next = (await response.json()) as BillingView;
        if (stopped) return;
        setView(next);
        if (next.plan === "pro") setState("active");
        else if (next.status === "failed" || next.status === "expired") setState("failed");
      } catch {
        // Keep waiting; the next tick tries again.
      }
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [state]);

  async function retry() {
    setBusy(true);
    setError("");
    const result = await openCheckout();
    if (result.ok) return;
    setBusy(false);
    if (result.kind === "already_pro") setState("active");
    else if (result.kind === "pending") setState("pending");
    else setError(result.message);
  }

  const until = shortDate(view.until);

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-120 flex-1 flex-col px-6 pt-10 pb-6" aria-live="polite">
      <div className="my-auto flex flex-col items-start">
        {state === "active" ? (
          <>
            <Mark done />
            <h1 className="m-0 mt-5 type-heading">You&apos;re on Pro</h1>
            <p className="m-0 mt-2 type-body text-muted-foreground">
              {pending ? `${pending.title} at ${pending.company} can go now, and every right swipe after it.` : "Every right swipe goes out now, no daily limit."}{until ? ` Renews on ${until} at ${PRO_PRICE}.` : ""} Cancel anytime in Account.
            </p>
          </>
        ) : state === "pending" ? (
          <>
            <h1 className="m-0 type-heading">Waiting for your bank to confirm</h1>
            <p className="m-0 mt-2 type-body text-muted-foreground">
              This can take a minute. If you paid by UPI, approve the {PRO_PRICE} monthly mandate in your UPI app.
            </p>
            <span aria-hidden="true" className="mt-6 block h-1 w-full overflow-hidden rounded-xs bg-track">
              <span className="block h-full w-1/3 bg-bar motion-safe:animate-pulse" />
            </span>
            <p className="m-0 mt-3 type-meta text-muted-foreground">
              {stillWaiting ? "Still waiting. You can close this: Pro starts when your bank confirms, and we'll show it here." : "You can close this. Pro starts when your bank confirms."}
            </p>
          </>
        ) : state === "failed" ? (
          <>
            <Mark done={false} />
            <h1 className="m-0 mt-5 type-heading">Payment didn&apos;t go through</h1>
            <p className="m-0 mt-2 type-body text-muted-foreground">Nothing was charged. Try again, or use another UPI app or card.</p>
          </>
        ) : (
          <>
            <Mark done={false} />
            <h1 className="m-0 mt-5 type-heading">Checkout closed</h1>
            <p className="m-0 mt-2 type-body text-muted-foreground">Nothing was charged. You&apos;re on Free, {view.freePerDay} applications a day.</p>
          </>
        )}
        {error ? <FieldError className="mt-3">{error}</FieldError> : null}
      </div>
      <div className="flex flex-col gap-2">
        {state === "active" && pending ? (
          <>
            <Button variant="primary" size="xl" className="w-full" disabled={sending} onClick={() => void sendPending(pending)}>
              {sending ? "Sending…" : `Send it to ${pending.company} now`}
            </Button>
            <Link href="/feed" onClick={clearPendingApply} className={buttonVariants({ variant: "quiet", size: "text", className: "w-full" })}>
              Back to your jobs
            </Link>
          </>
        ) : state === "active" || state === "pending" ? (
          <Link href="/feed" className={buttonVariants({ variant: state === "active" ? "primary" : "line", size: "xl", className: "w-full" })}>
            {state === "active" ? "Back to your jobs" : "Back to your jobs for now"}
          </Link>
        ) : (
          <>
            <Button variant="primary" size="xl" className="w-full" disabled={busy} onClick={() => void retry()}>
              {busy ? "Opening checkout…" : "Try again"}
            </Button>
            <Link href="/feed" className={buttonVariants({ variant: "quiet", size: "text", className: "w-full" })}>
              Not now
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
