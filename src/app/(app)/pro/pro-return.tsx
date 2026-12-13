"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Icon } from "@/components/ui/icons";
import { LOGO_ACCENT } from "@/components/brand/logo";
import { CompanyMark } from "@/components/ui/marks";
import { openCheckout } from "@/components/pro/checkout";
import { PRO_APPLIES_PER_DAY, ProMark, WingmanSays } from "@/components/pro/upgrade-sheet";
import { clearPendingApply, readPendingApply, type PendingApply } from "@/components/pro/pending";
import { useRouter } from "next/navigation";
import { forgetVisitedPages } from "@/lib/forget-pages";
import { PRO_PRICE, shortDate } from "@/modules/billing/price";
import type { BillingView } from "@/modules/billing/manage";

export type ReturnState = "pay" | "active" | "pending" | "failed" | "closed";

const POLL_MS = 3000;
const POLL_FOR_MS = 3 * 60 * 1000;
/** After the first three minutes, keep reading the plan, slowly, so "we'll show it here" stays true. */
const SLOW_POLL_MS = 15_000;

/** Pay page only: checkout charges today and renews a month on (Dodo's monthly plan), so the date is today's plus one. */
function renewalDate() {
  // Clamped to the next month's last day: setMonth on the 31st would land in the month after (31 Jan -> 3 Mar).
  const now = new Date();
  const lastOfNext = new Date(now.getFullYear(), now.getMonth() + 2, 0).getDate();
  return shortDate(new Date(now.getFullYear(), now.getMonth() + 1, Math.min(now.getDate(), lastOfNext)).toISOString());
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
  // The renewal date is the browser's today, so it is worked out after mount (the server's clock and zone may differ).
  const [renews, setRenews] = useState("");
  const router = useRouter();
  // Read after the first paint (sessionStorage is the browser's), in a timer so the effect itself sets no state.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setPending(readPendingApply());
      setRenews(renewalDate());
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  // Pro just turned on: drop the kept pages so the layout's badge, the "· Pro" pill and the feed's cap show Pro.
  useEffect(() => {
    if (state === "active") void forgetVisitedPages().catch(() => {});
  }, [state]);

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
    let timer: number | undefined;
    const tick = async () => {
      if (stopped) return;
      const slow = Date.now() - started > POLL_FOR_MS;
      if (slow) setStillWaiting(true);
      try {
        const response = await fetch("/api/billing", { cache: "no-store" });
        if (response.ok) {
          const next = (await response.json()) as BillingView;
          if (stopped) return;
          setView(next);
          if (next.plan === "pro") return setState("active");
          if (next.status === "failed" || next.status === "expired") return setState("failed");
        }
      } catch {
        // Keep waiting; the next tick tries again.
      }
      if (!stopped) timer = window.setTimeout(() => void tick(), slow ? SLOW_POLL_MS : POLL_MS);
    };
    timer = window.setTimeout(() => void tick(), POLL_MS);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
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

  if (state === "pay") {
    return (
      <div className="mx-auto flex min-h-0 w-full max-w-120 flex-1 flex-col px-6 pt-4 pb-6">
        <button
          type="button"
          onClick={() => (window.history.length > 1 ? router.back() : router.push("/feed"))}
          className="flex h-8 items-center gap-1 self-start border-0 bg-transparent p-0 type-body text-muted-foreground"
        >
          <Icon name="back" size={18} />
          Back
        </button>
        <h1 className="m-0 mt-4 type-heading">Wingman Pro</h1>
        <p className="m-0 mt-2 type-body text-muted-foreground">Up to {PRO_APPLIES_PER_DAY} applications a day.</p>
        <dl className="m-0 mt-4 flex flex-col gap-3 rounded-panel bg-surface p-4.5 shadow-soft">
          {[
            ["Plan", "Pro, monthly"],
            ["Today", PRO_PRICE],
            ["Renews", renews ? `${renews}, ${PRO_PRICE}` : PRO_PRICE],
          ].map(([term, value]) => (
            <div key={term} className="flex justify-between type-body">
              <dt className="text-muted-foreground">{term}</dt>
              <dd className="m-0 font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="m-0 mt-3.5 type-meta text-muted-foreground">UPI, card or netbanking: you pick on the next page.</p>
        {error ? <FieldError className="mt-3">{error}</FieldError> : null}
        <div className="mt-auto flex flex-col gap-2 pt-8">
          <Button variant="primary" size="xl" className="w-full bg-foreground text-background active:bg-foreground/85" disabled={busy} onClick={() => void retry()}>
            {busy ? "Opening checkout…" : `Pay ${PRO_PRICE}`}
          </Button>
          <p className="m-0 text-center type-meta text-faint">Cancel anytime; Pro stays until the date you paid for.</p>
        </div>
      </div>
    );
  }

  if (state === "active") {
    return (
      <div className="mx-auto flex min-h-0 w-full max-w-120 flex-1 flex-col px-6 pt-6 pb-6" aria-live="polite">
        <WingmanSays expression="wink">Thank you. Let&apos;s go.</WingmanSays>
        <h1 className="m-0 mt-4 type-heading">Pro is on</h1>
        <p className="m-0 mt-2 type-body text-muted-foreground">
          The {view.freePerDay}-a-day limit is off. Swipe right up to {PRO_APPLIES_PER_DAY} times a day.
        </p>
        <div className="mt-4.5 rounded-card bg-inverse p-5.5 text-inverse-foreground motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-3 motion-safe:duration-600 motion-safe:ease-calm dark:bg-surface dark:text-foreground dark:shadow-[var(--face-ring)]">
          <span className="flex items-center gap-2 type-body font-semibold">
            <ProMark size={20} />
            Wingman Pro
          </span>
          <div className="my-4 flex items-end gap-4.5">
            <div>
              <s className="text-[2.125rem] leading-none font-semibold tabular-nums opacity-55">{view.freePerDay}</s>
              <span className="mt-1 block type-meta opacity-70">a day on Free</span>
            </div>
            <div>
              <span className="block type-score text-[4rem] leading-[0.9] font-semibold tabular-nums" style={{ color: LOGO_ACCENT }}>{PRO_APPLIES_PER_DAY}</span>
              <span className="mt-1 block type-meta opacity-70">a day on Pro</span>
            </div>
          </div>
          <div className="flex justify-between border-t border-current/15 pt-3 type-body opacity-80">
            <span>{PRO_PRICE} a month</span>
            {until ? <span>Renews {until}</span> : null}
          </div>
        </div>
        {pending ? (
          <div className="mt-3.5 flex items-center gap-3 rounded-panel bg-sunk p-3.5">
            <CompanyMark name={pending.company} size={40} />
            <div className="min-w-0">
              <b className="block truncate type-body leading-tight font-semibold">{pending.company} goes out now</b>
              <span className="block truncate type-meta text-muted-foreground">{pending.title}</span>
            </div>
          </div>
        ) : null}
        {error ? <FieldError className="mt-3">{error}</FieldError> : null}
        <div className="mt-auto flex flex-col gap-2 pt-8">
          {pending ? (
            <>
              <Button variant="primary" size="xl" className="w-full" disabled={sending} onClick={() => void sendPending(pending)}>
                {sending ? "Sending…" : `Send it to ${pending.company} now`}
              </Button>
              <Link href="/feed" onClick={clearPendingApply} className={buttonVariants({ variant: "quiet", size: "text", className: "w-full" })}>
                Back to your jobs
              </Link>
            </>
          ) : (
            <Link href="/feed" className={buttonVariants({ variant: "primary", size: "xl", className: "w-full" })}>
              Back to your jobs
            </Link>
          )}
          <p className="m-0 text-center type-meta text-faint">Your plan and invoices are in Account. Cancel anytime.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-120 flex-1 flex-col px-6 pt-6 pb-6" aria-live="polite">
      {state === "pending" ? (
        <>
          <WingmanSays expression="read">Waiting on your bank.</WingmanSays>
          <h1 className="m-0 mt-4 type-heading">Almost there</h1>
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
          <WingmanSays expression="sad">That didn&apos;t go through.</WingmanSays>
          <h1 className="m-0 mt-4 type-heading">Payment didn&apos;t go through</h1>
          <p className="m-0 mt-2 type-body text-muted-foreground">Nothing was charged. Try again, or use another UPI app or card.</p>
        </>
      ) : (
        <>
          <WingmanSays expression="idle">No problem.</WingmanSays>
          <h1 className="m-0 mt-4 type-heading">Checkout closed</h1>
          <p className="m-0 mt-2 type-body text-muted-foreground">Nothing was charged. You&apos;re on Free, {view.freePerDay} applications a day.</p>
        </>
      )}
      {error ? <FieldError className="mt-3">{error}</FieldError> : null}
      <div className="mt-auto flex flex-col gap-2 pt-8">
        {state === "pending" ? (
          <Link href="/feed" className={buttonVariants({ variant: "line", size: "xl", className: "w-full" })}>
            Back to your jobs for now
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
