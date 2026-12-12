"use client";

import { useCallback, useEffect, useState } from "react";
import { WingmanFace } from "@/components/brand/face";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/patterns/content";
import { DailyReading, DailyReveal, type RevealPick } from "@/components/patterns/daily-reveal";
import { useGuestSheet } from "@/components/guest-sheet";
import type { DailyStats, FeedJob } from "@/modules/jobs";
import { SwipeDeck } from "./swipe-deck";

/** How long the count waits for `guest-warm`'s set before it shows the ranked list as it stands (TDD 4.5 step 5). */
const WAIT_MS = 20_000;
const POLL_MS = 2_000;
/** This tab has played the guest's reveal: back on the feed, the cards come straight away. */
const REVEAL_KEY = "wingman:guest-reveal";

type Matches = { stats: DailyStats; picks: RevealPick[]; jobs: FeedJob[] };
type Load = { state: "loading" } | { state: "error" } | ({ state: "ready"; reveal: boolean } & Matches);

/**
 * D5 guest feed (owner, 12 Dec; design/journey.html `reveal` and `feed`; docs/journey/TDD.md 4.5 step 5-6, 5): the
 * guest's own matches in the real deck. First the count ("Checked N open jobs", Start swiping), once per tab; then the
 * same cards, Skip saved on the guest, and the first Apply opens the sign-in sheet with that job pending. The matches
 * are read through /api/guest/matches (its read limits); a page load never calls the model.
 */
export function GuestFeed() {
  const sheet = useGuestSheet();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);

  const fetchMatches = useCallback(async (fallback: boolean) => {
    const response = await fetch(`/api/guest/matches${fallback ? "?fallback=1" : ""}`, { cache: "no-store" }).catch(() => null);
    if (response?.status === 401) {
      // Deleted after its day, or started over in another tab: the upload says so.
      window.location.replace("/onboarding/resume");
      return "gone" as const;
    }
    if (response?.status === 202) return "waiting" as const;
    if (!response?.ok) return "error" as const;
    const body = (await response.json().catch(() => null)) as (Matches & { ready: boolean }) | null;
    return body?.ready ? body : ("error" as const);
  }, []);

  useEffect(() => {
    let stopped = false;
    const started = Date.now();
    async function run() {
      while (!stopped) {
        const fallback = Date.now() - started >= WAIT_MS;
        const result = await fetchMatches(fallback);
        if (stopped || result === "gone") return;
        if (result === "error") return setLoad({ state: "error" });
        if (result !== "waiting") {
          let played = false;
          try {
            played = sessionStorage.getItem(REVEAL_KEY) === "1";
          } catch {
            // Storage blocked: the count plays each visit.
          }
          return setLoad({ state: "ready", stats: result.stats, picks: result.picks, jobs: result.jobs, reveal: !played && result.jobs.length > 0 });
        }
        await new Promise((resolve) => window.setTimeout(resolve, POLL_MS));
      }
    }
    void run();
    return () => {
      stopped = true;
    };
  }, [fetchMatches, attempt]);

  const fits = load.state === "ready" ? Math.max(load.stats.fits, load.jobs.length) : 0;
  useEffect(() => {
    sheet?.setMatches(fits);
  }, [sheet, fits]);

  if (load.state === "loading") return <DailyReading />;
  if (load.state === "error") {
    return (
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
    );
  }
  const signIn = (
    <Button variant="primary" size="xl" className="w-full" onClick={() => sheet?.open(null)}>
      Sign in with WhatsApp
    </Button>
  );
  if (load.jobs.length === 0) {
    return (
      <EmptyState
        art={<WingmanFace expression="think" size={72} className="mb-5" />}
        title="Nothing fits you today"
        text="New jobs come in every day. Sign in and I'll show you the first ones that fit."
        actions={signIn}
      />
    );
  }
  if (load.reveal) {
    return (
      <DailyReveal
        picks={load.picks}
        stats={load.stats}
        full
        note="Swipe right and I'll ask for your WhatsApp number, once."
        onSeen={() => {
          try {
            sessionStorage.setItem(REVEAL_KEY, "1");
          } catch {
            // Storage blocked: it plays again next visit.
          }
        }}
        // The deck starts at the card the guest brought to the front, the rest in their order after it.
        onOpen={(index) => {
          const jobs = index > 0 ? [...load.jobs.slice(index), ...load.jobs.slice(0, index)] : load.jobs;
          setLoad({ ...load, jobs, reveal: false });
        }}
      />
    );
  }
  return (
    <SwipeDeck
      jobs={load.jobs}
      query=""
      stats={{ sentToday: 0, inProgress: 0 }}
      widenFilters={null}
      guest={{
        onApply: (job) => sheet?.open({ jobId: job.id, title: job.title, company: job.company }),
        end: (
          <EmptyState
            art={<WingmanFace expression="sleepy" size={72} className="mb-5" />}
            title="That's every match for now"
            text="Sign in and I'll apply to the ones you want, and show you new jobs as they land."
            actions={signIn}
          />
        ),
      }}
    />
  );
}
