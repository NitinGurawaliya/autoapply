"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { WingmanFace } from "@/components/brand/face";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/patterns/content";
import { DailyReading, DailyReveal, type RevealPick } from "@/components/patterns/daily-reveal";
import { SignInSheet, type SheetAnswers } from "@/components/patterns/sign-in-sheet";
import type { DailyStats } from "@/modules/jobs";
import { JourneyProgress } from "../journey";
import { ConfirmForm, type ConfirmFormProps } from "./confirm-form";

/** How long the count waits for `guest-warm`'s set before it shows the ranked list as it stands (TDD 4.5 step 5). */
const WAIT_MS = 20_000;
const POLL_MS = 2_000;

type Matches = { stats: DailyStats; picks: RevealPick[] };
type Load = { state: "loading" } | { state: "error" } | ({ state: "ready" } & Matches);

/**
 * D5 signed out (docs/journey/TDD.md 4.5, 4.6, 5): "This is you?", then the count and the top cards, view only; Start
 * swiping (or a card) opens the sheet: the two answers, the number, the code, and the deck opens signed in. The view is
 * kept in the address (`?view=matches`), so a guest back within the day lands where they left off.
 */
export function GuestFlow({
  formProps,
  matchesFirst,
  answers,
  googleSignIn,
}: {
  formProps: ConfirmFormProps;
  matchesFirst: boolean;
  answers: SheetAnswers;
  googleSignIn: (() => Promise<void>) | null;
}) {
  const router = useRouter();
  const [view, setView] = useState<"you" | "matches">(matchesFirst ? "matches" : "you");
  const [startingOver, setStartingOver] = useState(false);

  async function startOver() {
    setStartingOver(true);
    await fetch("/api/guest", { method: "DELETE" }).catch(() => null);
    // Gone or not, the upload is where to start again; a failed delete is still swept at the end of the day.
    router.replace("/onboarding/resume");
  }

  if (view === "you") {
    return (
      <ConfirmForm
        {...formProps}
        guest={{
          startingOver,
          onStartOver: () => void startOver(),
          onSaved: () => {
            window.history.replaceState(null, "", "/onboarding/confirm?view=matches");
            setView("matches");
          },
        }}
      />
    );
  }
  return <GuestMatches answers={answers} googleSignIn={googleSignIn} />;
}

function GuestMatches({ answers, googleSignIn }: { answers: SheetAnswers; googleSignIn: (() => Promise<void>) | null }) {
  const router = useRouter();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [sheet, setSheet] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const fetchMatches = useCallback(async (fallback: boolean) => {
    const response = await fetch(`/api/guest/matches${fallback ? "?fallback=1" : ""}`, { cache: "no-store" }).catch(() => null);
    if (response?.status === 401) {
      // Deleted after its day, or started over in another tab: the upload says so.
      router.replace("/onboarding/resume");
      return "gone" as const;
    }
    if (response?.status === 202) return "waiting" as const;
    if (!response?.ok) return "error" as const;
    const body = (await response.json().catch(() => null)) as (Matches & { ready: boolean }) | null;
    return body?.ready ? body : ("error" as const);
  }, [router]);

  useEffect(() => {
    let stopped = false;
    const started = Date.now();
    async function run() {
      while (!stopped) {
        const fallback = Date.now() - started >= WAIT_MS;
        const result = await fetchMatches(fallback);
        if (stopped || result === "gone") return;
        if (result === "error") return setLoad({ state: "error" });
        if (result !== "waiting") return setLoad({ state: "ready", stats: result.stats, picks: result.picks });
        await new Promise((resolve) => window.setTimeout(resolve, POLL_MS));
      }
    }
    void run();
    return () => {
      stopped = true;
    };
  }, [fetchMatches, attempt]);

  const fits = load.state === "ready" ? Math.max(load.stats.fits, load.picks.length) : 0;

  return (
    <>
      <JourneyProgress step="reveal" />
      {load.state === "loading" ? (
        <DailyReading />
      ) : load.state === "error" ? (
        <EmptyState
          art={<WingmanFace expression="sad" size={72} className="mb-5" />}
          title="I couldn't load your matches"
          text="Your resume is still here. Try again."
          actions={
            <Button
              variant="primary"
              size="xl"
              className="w-full"
              onClick={() => {
                setLoad({ state: "loading" });
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </Button>
          }
        />
      ) : load.picks.length === 0 ? (
        <EmptyState
          art={<WingmanFace expression="think" size={72} className="mb-5" />}
          title="Nothing fits you today"
          text="New jobs come in every day. Sign in and I'll show you the first ones that fit."
          actions={
            <Button variant="primary" size="xl" className="w-full" onClick={() => setSheet(true)}>
              Sign in with WhatsApp
            </Button>
          }
        />
      ) : (
        <DailyReveal picks={load.picks} stats={load.stats} full onSeen={() => undefined} onOpen={() => setSheet(true)} note="Sign in with WhatsApp to start. Once." />
      )}
      <SignInSheet open={sheet} onOpenChange={setSheet} matches={fits} answers={answers} googleSignIn={googleSignIn} />
    </>
  );
}
