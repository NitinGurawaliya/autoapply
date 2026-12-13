"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Icon } from "@/components/ui/icons";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { UpgradeSheet } from "@/components/pro/upgrade-sheet";
import { PRO_PRICE, shortDate } from "@/modules/billing/price";
import type { BillingView } from "@/modules/billing/manage";

const SECTION = "box-border flex flex-col gap-2.5 rounded-panel border border-line bg-surface p-4";

/**
 * Phase B, B6 (docs/payments/TDD.md 5, design/pro.html 7a/7b): the plan, its price and renewal date, and both exits.
 * Cancel is a plain row, not hidden and not red; a cancelled Pro says the date it ends and what Free keeps.
 */
export function PlanSection({ initial }: { initial: BillingView }) {
  const [view, setView] = useState(initial);
  const [busy, setBusy] = useState<"cancel" | "resume" | "portal" | null>(null);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [upgrading, setUpgrading] = useState(false);

  async function call(action: "cancel" | "resume" | "portal") {
    setBusy(action);
    setError("");
    try {
      const response = await fetch(`/api/billing/${action}`, { method: "POST" });
      if (!response.ok) throw new Error(response.status === 429 ? "Too many tries. Try again in a while." : "Couldn't reach payments. Try again.");
      const body = (await response.json()) as BillingView & { url?: string };
      if (action === "portal" && body.url) {
        window.location.href = body.url;
        return;
      }
      setView(body);
      setConfirming(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn't reach payments. Try again.");
    } finally {
      setBusy(null);
    }
  }

  const until = shortDate(view.until);
  const onHold = view.plan === "free" && (view.status === "on_hold" || view.status === "past_due");

  const manageRow = (
    <button
      type="button"
      onClick={() => void call("portal")}
      disabled={busy !== null}
      className="flex h-11 w-full items-center justify-between border-0 border-t border-line bg-transparent p-0 text-left type-body text-foreground disabled:text-faint"
    >
      <span>{busy === "portal" ? "Opening…" : "Manage payment and invoices"}</span>
      <Icon name="external" size={18} className="text-muted-foreground" />
    </button>
  );

  return (
    <section className={SECTION} aria-labelledby="plan-title">
      <h2 id="plan-title" className="m-0 type-meta font-semibold text-muted-foreground">Plan</h2>
      {view.plan === "pro" && !view.cancelAtPeriodEnd ? (
        <>
          <div className="flex items-baseline justify-between">
            <span className="type-section">Pro</span>
            <span className="type-body">{PRO_PRICE} a month</span>
          </div>
          <p className="m-0 type-meta text-muted-foreground">{until ? `Renews on ${until}` : "Unlimited applications"}</p>
          <div className="mt-1 flex flex-col">
            {manageRow}
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="flex h-11 w-full items-center justify-between border-0 border-t border-line bg-transparent p-0 text-left type-body text-foreground"
            >
              <span>Cancel Pro</span>
              <Icon name="back" size={18} className="rotate-180 text-muted-foreground" />
            </button>
          </div>
        </>
      ) : view.plan === "pro" ? (
        <>
          <span className="type-section">Pro until {until}</span>
          <p className="m-0 type-meta text-muted-foreground">Won&apos;t renew. After {until} you&apos;re on Free, {view.freePerDay} applications a day.</p>
          <Button variant="primary" size="lg" className="mt-2 w-full lg:w-auto lg:self-start" disabled={busy !== null} onClick={() => void call("resume")}>
            {busy === "resume" ? "Resuming…" : "Resume Pro"}
          </Button>
          <div className="mt-1 flex flex-col">{manageRow}</div>
        </>
      ) : onHold ? (
        <>
          <span className="type-section">Your renewal didn&apos;t go through</span>
          <p className="m-0 type-meta text-muted-foreground">You&apos;re on Free, {view.freePerDay} applications a day, until the payment goes through.</p>
          <Button variant="primary" size="lg" className="mt-2 w-full lg:w-auto lg:self-start" disabled={busy !== null} onClick={() => void call("portal")}>
            {busy === "portal" ? "Opening…" : "Update payment"}
          </Button>
        </>
      ) : (
        <>
          <div className="flex items-baseline justify-between">
            <span className="type-section">Free</span>
            <span className="type-body">{view.freePerDay} a day</span>
          </div>
          <p className="m-0 type-meta text-muted-foreground">Pro sends every application you swipe, every day, for {PRO_PRICE} a month.</p>
          <Button variant="line" size="lg" className="mt-2 w-full lg:w-auto lg:self-start" onClick={() => setUpgrading(true)}>
            Get Pro
          </Button>
          <UpgradeSheet open={upgrading} onOpenChange={setUpgrading} reason={{ kind: "account", freePerDay: view.freePerDay }} />
        </>
      )}
      {error && !confirming ? <FieldError className="mt-3">{error}</FieldError> : null}

      <Sheet open={confirming} onOpenChange={setConfirming}>
        <SheetContent>
          <SheetTitle className="m-0 mt-4 type-heading">Cancel Pro?</SheetTitle>
          <SheetDescription className="m-0 mt-2 type-body text-muted-foreground">
            {until
              ? `Pro stays until ${until}, the date you paid for. After that you're on Free, ${view.freePerDay} applications a day. Nothing more is charged.`
              : `You go back to Free, ${view.freePerDay} applications a day. Nothing more is charged.`}
          </SheetDescription>
          {error ? <FieldError className="mt-3">{error}</FieldError> : null}
          <Button variant="line" size="xl" className="mt-6 w-full" disabled={busy !== null} onClick={() => void call("cancel")}>
            {busy === "cancel" ? "Cancelling…" : "Cancel Pro"}
          </Button>
          <Button variant="primary" size="xl" className="mt-2 w-full" onClick={() => setConfirming(false)}>
            Keep Pro
          </Button>
        </SheetContent>
      </Sheet>
    </section>
  );
}
