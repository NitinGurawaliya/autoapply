"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

export type WaitingApplication = {
  id: string;
  company: string;
  title: string;
  waitingFor: "code" | "answers";
  promptId: string | null;
};

export type SentApplication = { id: string; company: string; logoUrl: string | null; title: string; submittedAt: number };
export type SentNews = { sent: SentApplication[]; sentTotal: number | null; sentThisWeek: number | null };

type SummaryState = {
  /** Null until the first poll returns. */
  waiting: WaitingApplication[] | null;
  /** Applications sent since the last "Sent!" moment this device showed (components/sent-celebration.tsx). */
  sent: SentNews | null;
  /** The moment was shown for everything sent up to `submittedAt`: never show those again on this device. */
  celebrated: (submittedAt: number) => void;
  /** Poll now, e.g. right after the user answered something. */
  refresh: () => void;
  /** Applications sent today and still on the way; null until the first poll returns (the page's own count shows). */
  sentToday: number | null;
  inProgress: number | null;
  /** Started today against the daily cap (governance dailyUsage); null until the first poll returns. */
  usedToday: number | null;
  /** The latest change to any of the user's applications (ms); null until the first poll returns. */
  changedAt: number | null;
};

type Counts = { sentToday: number | null; inProgress: number | null; usedToday: number | null; changedAt: number | null };
const NO_COUNTS: Counts = { sentToday: null, inProgress: null, usedToday: null, changedAt: null };

// How often the shell asks: every 5 s while an application is on its way (or one changed in the last two minutes), once
// a minute otherwise (16 Dec: an idle open tab asked 720 times an hour). A swipe, and coming back to the tab, ask at once.
const POLL_MS = 5000;
const IDLE_POLL_MS = 60_000;
const SETTLE_MS = 2 * 60 * 1000;
// Until when this device has shown the "Sent!" moment (ms). A first visit starts from now, so it never replays history.
const CELEBRATED_KEY = "wingman:celebrated-until";
const SummaryContext = createContext<SummaryState>({ waiting: null, sent: null, celebrated: () => undefined, refresh: () => undefined, ...NO_COUNTS });

let blockedStart: number | undefined;

function readCelebrated(): number {
  try {
    const stored = Number(localStorage.getItem(CELEBRATED_KEY));
    if (Number.isFinite(stored) && stored > 0) return stored;
    const now = Date.now();
    localStorage.setItem(CELEBRATED_KEY, String(now));
    return now;
  } catch {
    // Storage blocked: this tab's own start, so at least nothing old is shown.
    // Fixed once, so a later poll does not move it past what was just sent.
    blockedStart ??= Date.now();
    return blockedStart;
  }
}

/**
 * The one poller in the shell. The nav badge, the tab-title badge and notifications, and the input popup all read
 * from it, so an open tab sends one small request every few seconds, and none while the tab is hidden.
 */
export function ApplicationsSummaryProvider({ children }: { children: React.ReactNode }) {
  const [waiting, setWaiting] = useState<WaitingApplication[] | null>(null);
  const [sent, setSent] = useState<SentNews | null>(null);
  const [counts, setCounts] = useState<Counts>(NO_COUNTS);
  const inFlight = useRef(false);
  const since = useRef<number | null>(null);
  // Whether anything is moving, and when the last request went out: what decides the next one.
  const busy = useRef(false);
  const askedAt = useRef(0);

  const poll = useCallback(async () => {
    if (inFlight.current || document.visibilityState === "hidden") return;
    inFlight.current = true;
    askedAt.current = Date.now();
    try {
      // Another tab (or this one) may have shown the moment since the last tick: never show it twice.
      since.current = Math.max(since.current ?? 0, readCelebrated());
      // A request that hangs must not block every later tick behind the in-flight guard.
      const response = await fetch(`/api/applications/summary?since=${since.current}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
      if (!response.ok) return;
      const body = (await response.json()) as { waiting: WaitingApplication[]; sentToday?: number; inProgress?: number; usedToday?: number; changedAt?: number } & Partial<SentNews>;
      busy.current = (body.inProgress ?? 0) > 0 || Date.now() - (body.changedAt ?? 0) < SETTLE_MS;
      // The same list again keeps the same array, so nothing that reads it renders again.
      setWaiting((current) => (current && JSON.stringify(current) === JSON.stringify(body.waiting) ? current : body.waiting));
      if (typeof body.sentToday === "number" && typeof body.inProgress === "number") {
        const next: Counts = {
          sentToday: body.sentToday,
          inProgress: body.inProgress,
          usedToday: typeof body.usedToday === "number" ? body.usedToday : null,
          changedAt: typeof body.changedAt === "number" ? body.changedAt : null,
        };
        setCounts((current) =>
          current.sentToday === next.sentToday && current.inProgress === next.inProgress && current.usedToday === next.usedToday && current.changedAt === next.changedAt ? current : next,
        );
      }
      // Only news replaces news: an empty answer while a moment is on screen must not take it away. Only what was sent
      // after the moment last shown counts (the request may have started before another tab showed it).
      const fresh = (body.sent ?? []).filter((application) => application.submittedAt > (since.current ?? 0));
      if (fresh.length > 0) setSent({ sent: fresh, sentTotal: body.sentTotal ?? null, sentThisWeek: body.sentThisWeek ?? null });
    } catch {
      // Keep the last known state; the next tick tries again.
    } finally {
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    // poll() sets state only after its fetch resolves (subscribing to an external source), not synchronously.
    void poll();
    const timer = window.setInterval(() => {
      if (busy.current || Date.now() - askedAt.current >= IDLE_POLL_MS) void poll();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void poll();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [poll]);

  const celebrated = useCallback((submittedAt: number) => {
    since.current = Math.max(since.current ?? 0, submittedAt);
    try {
      localStorage.setItem(CELEBRATED_KEY, String(since.current));
    } catch {
      // Storage blocked: this tab still remembers it.
    }
    setSent(null);
  }, []);

  const refresh = useCallback(() => void poll(), [poll]);
  return <SummaryContext.Provider value={{ waiting, sent, celebrated, refresh, ...counts }}>{children}</SummaryContext.Provider>;
}

export function useApplicationsSummary() {
  return useContext(SummaryContext);
}
