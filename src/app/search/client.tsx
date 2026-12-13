"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormStatus } from "react-dom";
import { cn } from "cn";
import { Icon } from "@/components/ui/icons";
import { explainOutcome } from "@/lib/explain";

// The search page's two moving parts (design/search.html): the box behind the top bar's search icon on a list, and Apply.

/** The search icon; opens the box under the top bar, keeping the city and experience chosen. */
export function SearchToggle({ q, keep }: { q: string; keep: Record<string, string> }) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={open ? "Close search" : "Search"}
        className="flex size-11 items-center justify-center rounded-full ring-1 ring-input transition-transform duration-120 ease-calm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:scale-[0.98]"
      >
        <Icon name={open ? "close" : "search"} size={18} />
      </button>
      {open ? (
        <div
          className="absolute inset-x-0 top-full z-20 pt-2"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            setOpen(false);
            trigger.current?.focus();
          }}
        >
          <SearchBox q={q} keep={keep} inputRef={input} />
        </div>
      ) : null}
    </>
  );
}

/** The box: a GET form to /search, so a search has its own address and works without scripts. */
export function SearchBox({ q = "", keep = {}, inputRef, className }: { q?: string; keep?: Record<string, string>; inputRef?: React.Ref<HTMLInputElement>; className?: string }) {
  return (
    <form method="get" action="/search" role="search" className={cn("relative", className)}>
      {Object.entries(keep).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-4.5 -translate-y-1/2 text-faint" />
      <input
        ref={inputRef}
        type="search"
        name="q"
        defaultValue={q}
        maxLength={80}
        placeholder="Search a role, skill or company"
        aria-label="Search jobs"
        enterKeyHint="search"
        className="h-12 w-full rounded-full bg-surface pr-4 pl-12 type-body text-foreground ring-1 ring-input placeholder:text-faint focus-visible:outline-2 focus-visible:outline-ring"
      />
    </form>
  );
}

/** Apply with agent: held while the action runs (to Google, the resume step, or the job). */
export function ApplyButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      aria-busy={pending}
      className="flex h-11 w-full items-center justify-center rounded-full bg-inverse px-4 type-body font-semibold whitespace-nowrap text-inverse-foreground transition-transform duration-120 ease-calm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:scale-[0.98] disabled:opacity-60"
    >
      {pending ? "Opening…" : "Apply with agent"}
    </button>
  );
}

/**
 * Signed in with a profile (Q5): Apply sends the same right swipe as the feed and the job page (/api/swipes), from the
 * card. Then the card links to the application; a swipe the rules refuse says why, on the card.
 */
export function SwipeApply({ jobId }: { jobId: string }) {
  const router = useRouter();
  const [state, setState] = useState<{ kind: "idle" | "busy" } | { kind: "sent"; applicationId: string } | { kind: "said"; text: string; retry: boolean }>({ kind: "idle" });
  async function send() {
    setState({ kind: "busy" });
    try {
      const response = await fetch("/api/swipes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jobId, direction: "right" }) });
      const body = (await response.json().catch(() => ({}))) as { blocked?: string; error?: string; applicationId?: string };
      if (response.ok && body.applicationId) {
        setState({ kind: "sent", applicationId: body.applicationId });
        // The server-rendered list (and its router cache) still shows Apply: refreshed, Back shows the sent state.
        router.refresh();
        return;
      }
      if (response.status === 429) return setState({ kind: "said", text: "Your agent is busy. Try again in a minute.", retry: true });
      if (response.status === 409 && body.error === "already_swiped") return setState({ kind: "said", text: "You decided on this one already.", retry: false });
      if (response.status === 403 && body.blocked) return setState({ kind: "said", text: explainOutcome("blocked", body.blocked).headline, retry: false });
      throw new Error("not saved");
    } catch {
      setState({ kind: "said", text: "That didn't go through.", retry: true });
    }
  }
  if (state.kind === "sent") {
    return (
      <Link href={`/applications/${state.applicationId}`} className="flex h-11 w-full items-center justify-center gap-2 rounded-full px-4 type-body font-semibold whitespace-nowrap ring-1 ring-line-strong">
        <span aria-hidden="true" className="size-2 rounded-full bg-foreground motion-safe:animate-pulse" />
        Applying
      </Link>
    );
  }
  if (state.kind === "said") {
    return (
      <div className="flex min-h-11 items-center justify-between gap-3">
        <p className="m-0 type-meta text-muted-foreground" role="status">
          {state.text}
        </p>
        {state.retry ? (
          <button
            type="button"
            onClick={() => void send()}
            className="flex h-11 flex-none items-center justify-center rounded-full px-4 type-body font-semibold whitespace-nowrap ring-1 ring-line-strong transition-transform duration-120 ease-calm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:scale-[0.98]"
          >
            Try again
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => void send()}
      disabled={state.kind === "busy"}
      aria-busy={state.kind === "busy"}
      className="flex h-11 w-full items-center justify-center rounded-full bg-inverse px-4 type-body font-semibold whitespace-nowrap text-inverse-foreground transition-transform duration-120 ease-calm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:scale-[0.98] disabled:opacity-60"
    >
      {state.kind === "busy" ? "Sending…" : "Apply with agent"}
    </button>
  );
}
