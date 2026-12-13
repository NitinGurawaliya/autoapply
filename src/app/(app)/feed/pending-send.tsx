"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { WingmanFace } from "@/components/brand/face";
import { Message, Spinner, type Problem } from "@/components/account/phone-code-form";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { FieldLabel, InputBox } from "@/components/ui/field";
import { clearGuestPending, readGuestPending, type GuestPending } from "@/components/guest-pending";
import { pendingJob } from "./pending-job";

// Notice period in days, as the answers are saved ("Now" is 0); the journey's four plus onboarding's 15 days.
const NOTICE = [
  { label: "Now", value: "0" },
  { label: "15 days", value: "15" },
  { label: "30 days", value: "30" },
  { label: "60 days", value: "60" },
  { label: "90 days", value: "90" },
];
const PAY = /^\d{1,4}(\.\d{1,2})?$/;

/**
 * "Two things, once" (D5 guest feed; design/journey.html `two`; docs/journey/TDD.md 4.6 step 6): signed in, the job a
 * guest's Apply left pending in this tab (components/guest-pending.ts). Notice period and expected pay as the user's own
 * answers (PUT /api/answers), then "Send it" applies through the normal swipe-right path (/api/swipes, governance and
 * all) and opens the application. Nothing goes out without that tap: the pending job is only a suggestion.
 */
export function PendingSend({ saved }: { saved: { notice_period: string; expected_ctc: string } }) {
  const router = useRouter();
  const [pending, setPending] = useState<GuestPending | null>(null);
  const [notice, setNotice] = useState(NOTICE.some((option) => option.value === saved.notice_period) ? saved.notice_period : "");
  const [pay, setPay] = useState(saved.expected_ctc);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>(null);
  // The job closed while the guest signed in: said once, Send off, only "Not now" left.
  const [gone, setGone] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);

  // Read after mount: sessionStorage is the browser's (the server renders nothing here).
  useEffect(() => {
    // The tab keeps only the id; the title and company shown come from the server, so the screen names the job sent.
    const stored = readGuestPending();
    if (!stored) return;
    let live = true;
    void pendingJob(stored.jobId).then(
      (job) => {
        if (!live) return;
        if (!job) return clearGuestPending();
        setPending({ jobId: stored.jobId, title: job.title, company: job.company });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);

  // The dialog takes focus on its title when it opens; Escape closes it unless a send is running.
  const open = pending !== null;
  useEffect(() => {
    if (!open) return;
    titleRef.current?.focus();
  }, [open]);
  useEffect(() => {
    if (!open || busy) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      clearGuestPending();
      setPending(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy]);

  if (!pending) return null;
  const job = pending;

  function close() {
    clearGuestPending();
    setPending(null);
  }

  async function sendIt() {
    if (busy || gone) return;
    const amount = pay.trim();
    if (!notice || !PAY.test(amount)) {
      setProblem({ text: !notice ? "Pick your notice period." : "Enter your expected pay in lakh, like 18 or 12.5.", tone: "error" });
      return;
    }
    setBusy(true);
    setProblem(null);
    const saving = await fetch("/api/answers", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        answers: [
          { key: "notice_period", question: "Notice period", answer: notice, source: "user" },
          { key: "expected_ctc", question: "Expected CTC", answer: amount, source: "user" },
        ],
      }),
    }).catch(() => null);
    if (!saving?.ok) {
      setBusy(false);
      setProblem({ text: "That didn't go through. Try again.", tone: "error" });
      return;
    }
    const response = await fetch("/api/swipes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jobId: job.jobId, direction: "right" }),
    }).catch(() => null);
    const body = ((await response?.json().catch(() => ({}))) ?? {}) as { applicationId?: string; blocked?: string; error?: string };
    if (response?.ok && body.applicationId) {
      clearGuestPending();
      router.push(`/applications/${body.applicationId}`);
      return;
    }
    setBusy(false);
    if (response?.status === 403 && body.applicationId) {
      // Held back by a rule: the application says which one.
      clearGuestPending();
      router.push(`/applications/${body.applicationId}`);
      return;
    }
    if (response?.status === 409) return close();
    if (response?.status === 402) return setProblem({ text: "Today's free applications are used. It's in your feed for tomorrow.", tone: "plain" });
    if (response?.status === 429) return setProblem({ text: "Your agent is busy. Try again in a minute.", tone: "plain" });
    if (response?.status === 404) {
      clearGuestPending();
      setGone(true);
      return setProblem({ text: "This job is no longer open.", tone: "plain" });
    }
    setProblem({ text: "That didn't go through. Try again.", tone: "error" });
  }

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="two-title" className="fixed inset-0 z-60 overflow-y-auto bg-background">
      <div className="mx-auto flex min-h-dvh w-full max-w-120 flex-col px-6 pt-[calc(2.5rem+env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] lg:justify-center">
        <p className="m-0 mb-3.5 flex items-center gap-2.5 type-body text-muted-foreground">
          <WingmanFace expression="idle" size={30} />
          <span>Almost every form asks these.</span>
        </p>
        <h1 id="two-title" ref={titleRef} tabIndex={-1} className="m-0 type-heading outline-none">
          Two things, once
        </h1>
        <p className="m-0 mt-1.5 type-body text-pretty text-muted-foreground">Then {job.company}&apos;s application goes out.</p>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void sendIt();
          }}
        >
          <fieldset className="m-0 mt-6 border-0 p-0">
            <legend className="mb-2.5 p-0 type-body font-semibold">Notice period</legend>
            <div className="grid grid-cols-3 gap-2">
              {NOTICE.map((option) => (
                <Chip
                  key={option.value}
                  shape="block"
                  className="h-12 px-1"
                  selected={notice === option.value}
                  onClick={() => {
                    setNotice(option.value);
                    setProblem(null);
                  }}
                >
                  {option.label}
                </Chip>
              ))}
            </div>
          </fieldset>
          <FieldLabel htmlFor="two-pay" className="mt-5 mb-2.5 block type-body font-semibold">
            Expected pay, a year
          </FieldLabel>
          <InputBox
            id="two-pay"
            inputMode="decimal"
            autoComplete="off"
            prefix="₹"
            suffix="lakh"
            placeholder="18"
            value={pay}
            onChange={(event) => {
              setPay(event.target.value.replace(/[^\d.]/g, "").slice(0, 7));
              setProblem(null);
            }}
          />
          <p className="m-0 mt-4 rounded-control bg-sunk px-3.5 py-3 type-meta">I never guess your pay or notice period. I reuse these.</p>
          <Message problem={problem} />
          <div className="mt-auto flex flex-col gap-1 pt-8 lg:mt-8">
            <Button type="submit" variant="primary" size="xl" className="w-full" aria-busy={busy || undefined} disabled={busy || gone}>
              {busy ? <Spinner /> : null}
              {busy ? "Sending" : "Send it"}
            </Button>
            <Button type="button" variant="quiet" size="text" className="w-full" disabled={busy} onClick={close}>
              Not now
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
