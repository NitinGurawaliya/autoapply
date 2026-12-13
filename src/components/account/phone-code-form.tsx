"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Button, buttonVariants } from "@/components/ui/button";
import { FieldLabel, InputBox } from "@/components/ui/field";
import { Icon } from "@/components/ui/icons";
import { OtpInput } from "@/components/ui/otp-input";
import { LogoMark } from "@/components/patterns/opening";

/**
 * Y12 (design/sign-in-phone.html, docs/whatsapp-onboarding/TDD.md 4.5 S2 and S4, 5): the number, then the 6-digit code
 * sent on WhatsApp. `signin` signs in (POST /api/auth/phone/start and /verify); `add` adds the number to the signed-in
 * account (POST /api/whatsapp/link/code and /verify). Every state the mockup draws: sending, wrong with tries left,
 * expired, not on WhatsApp, rate limited, unavailable. The number and the code are never logged or stored here.
 */

type Mode = "signin" | "add" | "change";

const ENDPOINTS: Record<Mode, { send: string; verify: string }> = {
  signin: { send: "/api/auth/phone/start", verify: "/api/auth/phone/verify" },
  add: { send: "/api/whatsapp/link/code", verify: "/api/whatsapp/link/verify" },
  // Y16: Change number, one route for both steps (the code makes the second).
  change: { send: "/api/whatsapp/number", verify: "/api/whatsapp/number" },
};

export type Problem = { text: string; tone: "error" | "plain" } | null;

const NETWORK = "That didn't go through. Try again.";

function waitWords(seconds: number) {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  if (minutes >= 45) {
    const hours = Math.round(minutes / 60) || 1;
    return hours === 1 ? "an hour" : `${hours} hours`;
  }
  return minutes === 1 ? "a minute" : `${minutes} minutes`;
}

export function sendProblem(error: string, retryAfterSeconds?: number): Problem {
  switch (error) {
    case "invalid_number":
      return { text: "Enter your 10-digit mobile number.", tone: "error" };
    case "country":
      return {
        text: "Only Indian numbers (+91) can sign in for now.",
        tone: "error",
      };
    case "not_on_whatsapp":
      return {
        text: "We couldn't reach this number on WhatsApp. Check it; Wingman works through WhatsApp.",
        tone: "error",
      };
    case "rate_limited":
      return {
        text: `Too many codes for this number. Try again in ${waitWords(retryAfterSeconds ?? 3600)}.`,
        tone: "plain",
      };
    case "number_in_use":
      return {
        text: "This number already has its own Wingman account.",
        tone: "error",
      };
    case "unauthorized":
      return { text: "Your session ended. Sign in again.", tone: "plain" };
    default:
      return { text: NETWORK, tone: "error" };
  }
}

export function verifyProblem(error: string, triesLeft?: number): Problem {
  switch (error) {
    case "wrong":
      return {
        text: `That code isn't right. ${triesLeft ?? 1} ${triesLeft === 1 ? "try" : "tries"} left.`,
        tone: "error",
      };
    case "expired":
    case "dead":
      return { text: "That code has expired. Send a new one.", tone: "error" };
    case "number_in_use":
      return {
        text: "This number already has its own Wingman account.",
        tone: "error",
      };
    case "test_number":
      return {
        text: "A test account can only add one of the test numbers.",
        tone: "error",
      };
    case "unauthorized":
      return { text: "Your session ended. Sign in again.", tone: "plain" };
    default:
      return { text: NETWORK, tone: "error" };
  }
}

/** 98765 43210 as typed; a pasted +91 or 0 in front is dropped. */
export function digitsOf(value: string) {
  let digits = value.replace(/\D/g, "");
  if (digits.length > 10 && digits.startsWith("91")) digits = digits.slice(2);
  if (digits.length > 10 && digits.startsWith("0")) digits = digits.slice(1);
  return digits.slice(0, 10);
}
export const shown = (digits: string) =>
  digits.length > 5 ? `${digits.slice(0, 5)} ${digits.slice(5)}` : digits;
const masked = (digits: string) => `+91 ••••• ••${digits.slice(-3)}`;

export function Spinner() {
  return (
    <svg className="size-4 shrink-0 animate-spin motion-reduce:animate-none" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 3a9 9 0 1 1-9 9" stroke="currentColor" strokeWidth={2.25} strokeLinecap="round" />
    </svg>
  );
}

export function Message({ problem }: { problem: Problem }) {
  if (!problem) return null;
  return (
    <p
      role="alert"
      className={cn(
        "m-0 mt-2.5 type-meta text-pretty",
        problem.tone === "error" ? "text-destructive" : "text-foreground",
      )}
    >
      {problem.text}
    </p>
  );
}

export function PhoneCodeForm({
  mode,
  heading,
  lead,
  whatsappAppUrl,
  below,
  after,
  onDone,
}: {
  mode: Mode;
  heading: string;
  lead: string;
  /** wa.me to our number with "app" typed: the way in when codes can't be sent (TDD 4.10). */
  whatsappAppUrl: string | null;
  /** Under the Send code button on the number screen (the consent line, the Google line, Later). */
  below?: ReactNode;
  /** Where to go once added (`add`); `signin` follows the server's `next`. */
  after?: string;
  onDone?: () => void;
}) {
  const [step, setStep] = useState<"number" | "code">("number");
  const [digits, setDigits] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [limited, setLimited] = useState(false);
  const [expired, setExpired] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const codeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (step !== "code" || resendAt <= now) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [step, resendAt, now]);

  // The code box has focus on arrival and again after a refused code, so a typo is fixed without a tap.
  useEffect(() => {
    if (step === "code" && !busy && !expired)
      codeRef.current?.querySelector("input")?.focus();
  }, [step, busy, expired, problem]);

  const endpoints = ENDPOINTS[mode];
  const waitLeft = Math.max(0, Math.ceil((resendAt - now) / 1000));

  async function send() {
    if (busy) return;
    if (digits.length !== 10) {
      setProblem(sendProblem("invalid_number"));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const response = await fetch(endpoints.send, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone: `+91${digits}` }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        resendIn?: number;
        error?: string;
        retryAfterSeconds?: number;
      };
      if (response.ok) {
        setUnavailable(false);
        setLimited(false);
        setExpired(false);
        setCode("");
        setResendAt(Date.now() + (body.resendIn ?? 30) * 1000);
        setNow(Date.now());
        setStep("code");
        return;
      }
      if (body.error === "code_unavailable") {
        setUnavailable(true);
        setStep("number");
        setProblem({
          text: "We can't send codes right now. Write app to us on WhatsApp for a sign-in link.",
          tone: "plain",
        });
        return;
      }
      setLimited(body.error === "rate_limited");
      setStep("number");
      setProblem(sendProblem(body.error ?? "network", body.retryAfterSeconds));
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
      const response = await fetch(endpoints.verify, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone: `+91${digits}`, code: value }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        next?: string;
        error?: string;
        triesLeft?: number;
      };
      if (response.ok) {
        onDone?.();
        window.location.assign(
          mode === "signin" ? (body.next ?? "/") : (after ?? "/"),
        );
        return;
      }
      if (body.error === "expired" || body.error === "dead") setExpired(true);
      // A wrong code empties the boxes, so the next try starts at the first one.
      if (body.error === "wrong") setCode("");
      setProblem(verifyProblem(body.error ?? "network", body.triesLeft));
      setBusy(false);
    } catch {
      setProblem(verifyProblem("network"));
      setBusy(false);
    }
  }

  if (step === "code") {
    return (
      <>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setStep("number");
            setProblem(null);
          }}
          className="-mt-2.5 -ml-1.5 inline-flex h-11 w-fit items-center gap-1.5 rounded-control border-0 bg-transparent px-1.5 type-body text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <Icon name="back" size={18} />
          Back
        </button>
        <h1 className="m-0 mt-8 type-heading text-balance">Enter the code</h1>
        <p className="m-0 mt-2.5 type-body text-pretty text-muted-foreground">
          Enter the 6-digit code we sent on WhatsApp to{" "}
          <span className="font-medium text-foreground">{masked(digits)}</span>.
        </p>
        <div ref={codeRef} className={cn("mt-7", expired && "opacity-50")}>
          <OtpInput
            id="phone-code"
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
        <div className="mt-3 flex gap-5">
          {!expired ? (
            <Button
              type="button"
              variant="underline"
              size="text"
              disabled={waitLeft > 0 || busy}
              onClick={() => void send()}
              className={cn(
                waitLeft > 0 && "no-underline text-muted-foreground",
              )}
            >
              {waitLeft > 0 ? `Send again in ${waitLeft} s` : "Send again"}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="underline"
            size="text"
            disabled={busy}
            onClick={() => {
              setStep("number");
              setProblem(null);
            }}
          >
            Change number
          </Button>
        </div>
        <div className="mt-auto pt-8">
          {expired ? (
            <Button
              type="button"
              variant="primary"
              size="xl"
              className="w-full"
              aria-busy={busy || undefined}
              onClick={() => void send()}
            >
              {busy ? <Spinner /> : null}
              {busy ? "Sending code" : "Send a new code"}
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              size="xl"
              className="w-full"
              disabled={code.length !== 6}
              aria-busy={busy || undefined}
              onClick={() => void verify(code)}
            >
              {busy ? <Spinner /> : null}
              {busy ? "Checking" : mode === "signin" ? "Sign in" : mode === "change" ? "Use this number" : "Add number"}
            </Button>
          )}
        </div>
      </>
    );
  }

  const appUrl = whatsappAppUrl ? `${whatsappAppUrl}?text=app` : null;
  // The form holds only the number (its button points at it by id), so a form passed in `below` (the Google line's
  // server action) is never nested inside it.
  const formId = `phone-form-${mode}`;
  return (
    <div className="flex flex-1 flex-col">
      <LogoMark />
      <h1 className="m-0 mt-10 type-heading text-balance">{heading}</h1>
      <p className="m-0 mt-2.5 type-body text-pretty text-muted-foreground">
        {lead}
      </p>
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <FieldLabel
          htmlFor="phone-number"
          tone="muted"
          className="mt-7 mb-2 block"
        >
          Mobile number
        </FieldLabel>
        <InputBox
          id="phone-number"
          type="tel"
          inputMode="numeric"
          autoComplete="tel-national"
          placeholder="10-digit number"
          prefix="+91"
          value={shown(digits)}
          readOnly={busy}
          aria-invalid={problem?.tone === "error" || undefined}
          boxClassName={cn(
            problem?.tone === "error" &&
              "border-destructive focus-within:border-destructive",
          )}
          onChange={(event) => {
            setDigits(digitsOf(event.target.value));
            if (problem) setProblem(null);
            setUnavailable(false);
            setLimited(false);
          }}
        />
      </form>
      <Message problem={problem} />
      <div className="mt-auto pt-8">
        {unavailable && appUrl ? (
          <>
            <a
              href={appUrl}
              className={cn(
                buttonVariants({ variant: "primary", size: "xl" }),
                "w-full",
              )}
            >
              Open WhatsApp
            </a>
            <p className="m-0 mt-3.5 type-meta text-muted-foreground">
              Opens a chat with Wingman with app typed in.
            </p>
          </>
        ) : (
          <>
            <Button
              type="submit"
              form={formId}
              variant="primary"
              size="xl"
              className="w-full"
              disabled={limited}
              aria-busy={busy || undefined}
            >
              {busy ? <Spinner /> : null}
              {busy ? "Sending code" : "Send code"}
            </Button>
            {below}
          </>
        )}
      </div>
    </div>
  );
}
