"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { digitsOf, Message, sendProblem, shown, Spinner, verifyProblem, type Problem } from "@/components/account/phone-code-form";
import { Button } from "@/components/ui/button";
import { FieldLabel, InputBox } from "@/components/ui/field";
import { OtpInput } from "@/components/ui/otp-input";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

type Step = "number" | "code";

/** The claim's refusals after a good code (docs/journey/TDD.md 4.6 step 3, 4.10), on top of the phone form's own. */
function claimProblem(error: string, triesLeft?: number): Problem {
  if (error === "account_unavailable") return { text: "This number's account can't take this resume. Try another number.", tone: "error" };
  if (error === "claim_failed") return { text: "Something broke on our side. Send a new code.", tone: "error" };
  return verifyProblem(error, triesLeft);
}

function Tick() {
  return (
    <span aria-hidden="true" className="grid size-4.5 flex-none place-items-center rounded-[50%] bg-inverse text-inverse-foreground">
      <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2.5 6.2 5 8.6l4.6-5.2" />
      </svg>
    </span>
  );
}

/**
 * The sign-in sheet (D5; `design/journey.html` `#sIn`; docs/journey/TDD.md 4.6, 5): a guest's first Apply in the feed
 * (or the nav's Sign in) asks the number and the 6-digit code on WhatsApp (POST /api/guest/intent for the claim intent,
 * then /api/auth/phone/start, /verify). The verify claims the guest into the account; the signed-in feed then asks
 * "Two things, once" and sends the pending job. The number and the code live in this component's state only, never
 * stored or logged. Dismissing it goes back to the cards. Bottom sheet on a phone, centred at 1024 px and up as the
 * prototype draws it.
 */
export function SignInSheet({
  open,
  onOpenChange,
  matches,
  pending = null,
  googleSignIn = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "Your resume and your N matches come with you." */
  matches: number;
  /** The job the Apply wanted: "Then X's application goes out." */
  pending?: { company: string } | null;
  /** "Signed up with Google before?" while the move is open (TDD 4.6 step 5): a server action, kept with the guest cookie. */
  googleSignIn?: (() => Promise<void>) | null;
}) {
  const [step, setStep] = useState<Step>("number");
  const [digits, setDigits] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>(null);
  const [limited, setLimited] = useState(false);
  const [expired, setExpired] = useState(false);
  // The claim intent Send code asks for first (api/guest/intent): sent with the code, so this sign-in claims the guest.
  const [claim, setClaim] = useState<string | null>(null);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const codeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (step !== "code" || resendAt <= now) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [step, resendAt, now]);

  // The code box has focus on arrival and again after a refused code.
  useEffect(() => {
    if (open && step === "code" && !busy && !expired) codeRef.current?.querySelector("input")?.focus();
  }, [open, step, busy, expired, problem]);

  // A reopened sheet starts without the last visit's message; the step (and a sent code) stays.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setProblem(null);
  }

  const waitLeft = Math.max(0, Math.ceil((resendAt - now) / 1000));

  function go(next: Step) {
    setProblem(null);
    setStep(next);
  }

  /** The claim intent for this sign-in (and the acknowledgements the sheet's line asks); null when it failed. */
  async function intent(): Promise<string | null> {
    if (claim) return claim;
    const response = await fetch("/api/guest/intent", { method: "POST" }).catch(() => null);
    if (response?.status === 401) {
      // The guest was deleted (its day is up): the upload says so.
      window.location.replace("/onboarding/resume");
      return null;
    }
    if (response?.status === 429) {
      setProblem({ text: "Too many tries just now. Try again in a minute.", tone: "plain" });
      return null;
    }
    const saved = response?.ok ? ((await response.json().catch(() => null)) as { claim?: string | null } | null) : null;
    if (!saved?.claim) {
      setProblem({ text: "That didn't go through. Try again.", tone: "error" });
      return null;
    }
    setClaim(saved.claim);
    return saved.claim;
  }

  async function send() {
    if (busy) return;
    if (digits.length !== 10) {
      setProblem(sendProblem("invalid_number"));
      return;
    }
    setBusy(true);
    setProblem(null);
    if (!(await intent())) {
      setBusy(false);
      return;
    }
    try {
      const response = await fetch("/api/auth/phone/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone: `+91${digits}` }),
      });
      const body = (await response.json().catch(() => ({}))) as { resendIn?: number; error?: string; retryAfterSeconds?: number };
      if (response.ok) {
        setLimited(false);
        setExpired(false);
        setCode("");
        setResendAt(Date.now() + (body.resendIn ?? 30) * 1000);
        setNow(Date.now());
        setStep("code");
        return;
      }
      setLimited(body.error === "rate_limited");
      setStep("number");
      setProblem(
        body.error === "code_unavailable"
          ? { text: "We can't send codes right now. Try again in a few minutes, or start on WhatsApp.", tone: "plain" }
          : sendProblem(body.error ?? "network", body.retryAfterSeconds),
      );
    } catch {
      setProblem(sendProblem("network"));
    } finally {
      setBusy(false);
    }
  }

  async function verify(value: string) {
    if (busy || value.length !== 6 || expired) return;
    setBusy(true);
    setProblem(null);
    try {
      const response = await fetch("/api/auth/phone/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone: `+91${digits}`, code: value, claim }),
      });
      const body = (await response.json().catch(() => ({}))) as { next?: string; error?: string; triesLeft?: number };
      if (response.ok) {
        // Signed in, the guest claimed: the deck opens with a full load, so the signed-in shell starts fresh.
        window.location.assign(body.next ?? "/feed");
        return;
      }
      // The sheet sat open past its hour: the code was not used; a new code asks for a fresh intent.
      if (body.error === "claim_expired") {
        setClaim(null);
        setStep("number");
        setProblem({ text: "That took a while. Send a new code.", tone: "plain" });
        setBusy(false);
        return;
      }
      // A spent code (claim failed after it) or an expired one: only a new code goes on.
      if (body.error === "expired" || body.error === "dead" || body.error === "claim_failed") setExpired(true);
      // A wrong code empties the boxes, so the next try starts at the first one.
      if (body.error === "wrong") setCode("");
      setProblem(claimProblem(body.error ?? "network", body.triesLeft));
      setBusy(false);
    } catch {
      setProblem(verifyProblem("network"));
      setBusy(false);
    }
  }

  const title = step === "number" ? "Sign in with your WhatsApp number" : "Check WhatsApp";

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (busy && !next) return;
        onOpenChange(next);
      }}
    >
      <SheetContent
        className={cn(
          "px-5.5 pt-3 pb-[max(1.625rem,env(safe-area-inset-bottom))]",
          // The prototype at 1024 px and up: a centred card, 460 wide, no handle.
          "lg:inset-auto lg:top-1/2 lg:left-1/2 lg:max-h-[calc(100dvh-32px)] lg:w-115 lg:max-w-none lg:-translate-x-1/2 lg:-translate-y-1/2 lg:rounded-card lg:p-7 lg:data-open:slide-in-from-bottom-4 lg:data-closed:slide-out-to-bottom-4 lg:[&>span:first-child]:hidden",
        )}
      >
        <div className="mt-4.5 flex flex-col lg:mt-0">
          {step === "number" ? (
            <>
              <SheetTitle className="m-0 type-heading text-balance">{title}</SheetTitle>
              <SheetDescription className="m-0 mt-1.5 type-body text-pretty text-muted-foreground">
                We send a 6-digit code to WhatsApp. No password.{pending ? ` Then ${pending.company}'s application goes out.` : null}
              </SheetDescription>
              {/* Said before the number, not after (security review, 12 Dec): an account's resume is never replaced unseen. */}
              <p className="m-0 mt-4 flex items-center gap-3 rounded-control bg-sunk px-3.5 py-3 type-meta">
                <Tick />
                <span>
                  {matches > 0
                    ? `Your resume and your ${matches.toLocaleString("en-IN")} ${matches === 1 ? "match comes" : "matches come"} with you.`
                    : "Your resume comes with you."}{" "}
                  Signed in before? This resume replaces the one there.
                </span>
              </p>
              <form
                className="contents"
                onSubmit={(event) => {
                  event.preventDefault();
                  void send();
                }}
              >
                <FieldLabel htmlFor="sheet-phone" tone="muted" className="mt-5 mb-2 block">
                  Mobile number
                </FieldLabel>
                <InputBox
                  id="sheet-phone"
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel-national"
                  placeholder="10-digit number"
                  prefix="+91"
                  value={shown(digits)}
                  readOnly={busy}
                  aria-invalid={problem?.tone === "error" || undefined}
                  boxClassName={cn(problem?.tone === "error" && "border-destructive focus-within:border-destructive")}
                  onChange={(event) => {
                    setDigits(digitsOf(event.target.value));
                    if (problem) setProblem(null);
                    setLimited(false);
                  }}
                />
                <Message problem={problem} />
                {/* The acknowledgements ask (owner, 12 Dec, ARCHITECTURE 6.18): visible above Send code, which saves it. */}
                <p className="m-0 mt-3 type-meta text-muted-foreground">By continuing, you let me tick the privacy and &ldquo;my answers are true&rdquo; boxes on your applications.</p>
                <Button type="submit" variant="primary" size="xl" className="mt-4 w-full" disabled={limited} aria-busy={busy || undefined}>
                  {busy ? <Spinner /> : null}
                  {busy ? "Sending code" : "Send code"}
                </Button>
              </form>
              <p className="m-0 mt-3 type-meta text-pretty text-faint">
                By continuing you agree to the{" "}
                <Link href="/terms" className="text-muted-foreground underline underline-offset-2">
                  Terms
                </Link>{" "}
                and{" "}
                <Link href="/privacy" className="text-muted-foreground underline underline-offset-2">
                  Privacy Policy
                </Link>{" "}
                and to messages from Wingman on WhatsApp.
              </p>
              {googleSignIn ? (
                <form className="mt-2 border-t border-line pt-3" action={googleSignIn}>
                  <p className="m-0 type-meta text-muted-foreground">Signed up with Google before?</p>
                  <Button type="submit" variant="underline" size="text" className="-ml-1 px-1">
                    Sign in once to add your number
                  </Button>
                </form>
              ) : null}
            </>
          ) : (
            <>
              <SheetTitle className="m-0 type-heading">{title}</SheetTitle>
              <SheetDescription className="m-0 mt-1.5 type-body text-pretty text-muted-foreground">
                Enter the 6-digit code we sent on WhatsApp to <span className="font-semibold text-foreground">+91 {shown(digits)}</span>.
              </SheetDescription>
              <div ref={codeRef} className={cn("mt-5", expired && "opacity-50")}>
                <OtpInput
                  id="sheet-code"
                  label="6-digit code"
                  numeric
                  inputMode="numeric"
                  value={code}
                  disabled={expired}
                  invalid={problem?.tone === "error" && !expired}
                  onChange={(value) => {
                    if (busy) return;
                    const next = value.replace(/\D/g, "").slice(0, 6);
                    setCode(next);
                    if (problem && !expired) setProblem(null);
                    if (next.length === 6) void verify(next);
                  }}
                />
              </div>
              <Message problem={problem} />
              <div className="mt-2 flex gap-5">
                {!expired ? (
                  <Button
                    type="button"
                    variant="underline"
                    size="text"
                    disabled={waitLeft > 0 || busy}
                    onClick={() => void send()}
                    className={cn(waitLeft > 0 && "text-muted-foreground no-underline")}
                  >
                    {waitLeft > 0 ? `Send again in ${waitLeft} s` : "Send again"}
                  </Button>
                ) : null}
                <Button type="button" variant="underline" size="text" disabled={busy} onClick={() => go("number")}>
                  Change number
                </Button>
              </div>
              {expired ? (
                <Button type="button" variant="primary" size="xl" className="mt-4 w-full" aria-busy={busy || undefined} onClick={() => void send()}>
                  {busy ? <Spinner /> : null}
                  {busy ? "Sending code" : "Send a new code"}
                </Button>
              ) : (
                <Button type="button" variant="primary" size="xl" className="mt-4 w-full" disabled={code.length !== 6} aria-busy={busy || undefined} onClick={() => void verify(code)}>
                  {busy ? <Spinner /> : null}
                  {busy ? "Checking" : "Sign in"}
                </Button>
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
