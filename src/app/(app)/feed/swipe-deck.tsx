"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { SoftChip } from "@/components/ui/chip";
import { Icon } from "@/components/ui/icons";
import { SegmentedProgress } from "@/components/ui/segmented-progress";
import { EmptyState } from "@/components/patterns/content";
import { DeckDoneArt } from "@/components/patterns/drawings";
import { JobCardSkeleton, type JobCardData } from "@/components/patterns/job-card";
import { StackCount, SwipeStage, type Direction, type SwipeStageHandle } from "@/components/patterns/swipe-stage";
import { reactionFace, reactionLine } from "@/components/patterns/agent-toast";
import { WingmanFace, type Expression } from "@/components/brand/face";
import { say, type Say } from "@/components/wingman-says";
import { explainOutcome } from "@/lib/explain";
import { DailyReveal, type RevealPick } from "@/components/patterns/daily-reveal";
import { useApplicationsSummary } from "@/components/applications-summary";
import { boardLabel } from "@/lib/board-label";
import { experienceChip, postedLabel, STAGE_LABEL, whereLabel } from "@/lib/job-facts";
import { STAGES, statusMeta } from "@/lib/status-meta";
import { useDesktop } from "@/lib/use-desktop";
import type { DailyView, FeedJob, FeedView } from "@/modules/jobs";
import { markOpenedFromFeed } from "../jobs/[id]/feed-back-link";
import { JobPane } from "./job-pane";
import { UnlockedJobs, UpgradeSheet, useRefillWords, type UpgradeReason } from "@/components/pro/upgrade-sheet";
import { useProMatches } from "@/components/pro/match-list";
import type { MatchRow } from "@/modules/billing/price";
import { rememberPendingApply } from "@/components/pro/pending";

// More cards are fetched in the background while this many or fewer are left, so the deck never runs dry while more
// jobs match (owner, 27 Nov: "keep fetching in the background so the user doesn't have to reload").
const REFILL_BELOW = 10;
const TOAST_POLL_MS = 1500;
// While the agent works the toast stays (a mock run takes ~30 s, a wait in the queue can be longer); a new right swipe
// replaces it. Once the outcome is in: sent and needs-you go quickly (the needs-you sheet opens by itself), a
// didn't-go-through stays long enough to read why.
const TOAST_LIVE_MAX_MS = 60_000;
const TOAST_AFTER_SENT_MS = 1600;
const TOAST_AFTER_STOP_MS = 4000;
// Wingman's reaction to a swipe (D6): its face and line hold this long, then the agent's own words take over.
const REACTION_MS = 2200;
// From 1024 px up the deck's column fits the window beside the job's page: the card takes what is left, within these.
const DECK_CARD_MIN = 330;
const DECK_CARD_MAX = 490;
const DECK_BOTTOM_PX = 16;

/** The day (YYYY-MM-DD, local) this device last played the swipe hint. */
const HINT_KEY = "wingman:swipe-hint";

function cardData(job: FeedJob, query: string, guest = false): JobCardData {
  return {
    company: job.company,
    role: job.title,
    posted: postedLabel(job.daysAgo),
    why: job.reason,
    where: whereLabel(job),
    experience: experienceChip(job),
    salary: job.salary,
    stage: job.stage ? (STAGE_LABEL[job.stage] ?? null) : null,
    skills: job.skills,
    parts: job.breakdown.parts,
    score: job.score,
    tier: job.tier,
    board: boardLabel(job.source),
    logoUrl: job.logoUrl,
    isNew: job.isNew,
    // A guest has no job page (it needs an account): the card has no "See details", the pane beside it has the job.
    detailHref: guest ? undefined : jobHref(job.id, query),
    learned: job.learnedNote,
    formFields: job.formFields ?? null,
  };
}

/** The job's page; it carries the feed's filters so its score matches the card and Back returns to the same feed. */
/** A job as the reveal's arc shows it (Phase R): the same facts as the card, smaller. */
function revealPick(job: FeedJob): RevealPick {
  const experience = experienceChip(job);
  return {
    id: job.id,
    company: job.company,
    logoUrl: job.logoUrl,
    title: job.title,
    board: boardLabel(job.source),
    place: whereLabel(job).split(",")[0].trim(),
    level: [experience.label, job.salary].filter(Boolean).join(" · ") || null,
    reason: job.reason,
    have: job.skills.have,
    parts: job.breakdown.parts.map((part) => ({ points: part.points, max: part.max })),
    score: job.score,
  };
}

function jobHref(id: string, query: string) {
  return query ? `/jobs/${id}?${query}` : `/jobs/${id}`;
}

/** The after-swipe card: one per right swipe (`key`), its application once /api/swipes answers (`id`), and its outcome. */
type Toast = {
  key: number;
  id: string | null;
  company: string;
  stage: number;
  status: string;
  error: string | null;
  /** Words of our own when the swipe itself failed (no application to explain). */
  detail?: string;
  started: number;
  hideAt: number;
  visible: boolean;
  /** The job's match score, for Wingman's reaction (D6), and whether the reaction is still on. */
  score: number;
  reacting: boolean;
};

/** The toast at a new status; the hide time is set once per status change, so polling never moves it. */
function withStatus(current: Toast, status: string, error: string | null, detail?: string): Toast {
  const meta = statusMeta(status);
  const stage = meta.stage === null ? current.stage : Math.max(current.stage, meta.stage);
  if (status === current.status) return { ...current, stage, error, detail };
  const now = Date.now();
  // Sent: the shell's "Sent to X" toast takes over at once (components/sent-celebration.tsx), so this one leaves now.
  const hideAt = meta.live
    ? current.started + TOAST_LIVE_MAX_MS
    : meta.group === "sent"
      ? now
      : meta.group === "needs"
        ? now + TOAST_AFTER_SENT_MS
        : now + TOAST_AFTER_STOP_MS;
  return { ...current, stage, status, error, detail, hideAt };
}

let toastKeys = 0;

/** A short line of Wingman's own that is not an application's progress: a Skip's side-eye, or why a swipe didn't go. */
type Note = { key: number; visible: boolean; expression: Expression; text: string; detail?: string; ms: number };

/**
 * What the nav's face says for the feed (owner, 12 Dec: the app icon reacts, no separate toast): the newer of the
 * application's progress and Wingman's note, while it is on.
 */
function sayFor(agent: Toast | null, note: Note | null): Say | null {
  const live = agent?.visible ? agent : null;
  const shown = note?.visible ? note : null;
  if (shown && (!live || shown.key > live.key)) return { key: shown.key, expression: shown.expression, text: shown.text, detail: shown.detail };
  if (!live) return null;
  const group = statusMeta(live.status).group;
  const at = Math.max(0, Math.min(3, live.stage));
  const href = live.id ? `/applications/${live.id}` : null;
  const outcome = explainOutcome(live.status, live.error);
  if (group === "sent") return { key: live.key, expression: "happy", text: `Sent to ${live.company}.`, detail: "Your agent submitted it", href, action: "View" };
  if (group === "failed") {
    return { key: live.key, expression: "sad", tone: "failed", text: "Didn't go through.", detail: `${live.detail ?? outcome.headline} · ${live.company}`, href, action: "View" };
  }
  if (group === "needs") return { key: live.key, expression: "think", tone: "needs", text: live.company, detail: live.detail ?? outcome.headline, href, action: "Answer" };
  if (live.reacting) {
    const reaction = { kind: "apply", score: live.score } as const;
    return { key: live.key, expression: reactionFace(reaction), text: reactionLine(reaction, live.company), detail: STAGES[at], href, action: "View" };
  }
  return { key: live.key, expression: "read", text: `On it. Filling ${live.company}'s form.`, detail: STAGES[at], href, action: "View" };
}

// Jobs swiped since this tab opened. It outlives the deck: a feed page kept in the browser for a minute (staleTimes)
// still lists cards swiped since it was built, and they must not come back.
const swipedThisVisit = new Set<string>();
// The ones applied to: the "jobs you skipped" view leaves these out, and shows the ones skipped on the way.
const appliedThisVisit = new Set<string>();

/** A job applied to or skipped from its own page: the deck drops its card when the feed opens again. */
export function markSwiped(jobId: string, direction: Direction = "left") {
  swipedThisVisit.add(jobId);
  if (direction === "right") appliedThisVisit.add(jobId);
}

/** A swipe from a job's page that was not saved: its card comes back to the deck. */
export function unmarkSwiped(jobId: string) {
  swipedThisVisit.delete(jobId);
  appliedThisVisit.delete(jobId);
}

export function SwipeDeck({
  jobs,
  query,
  view = "new",
  mainHref = "/feed",
  skippedHref = "/feed?view=skipped",
  stats,
  widenFilters,
  daily = null,
  free = null,
  aside,
  guest = null,
}: {
  jobs: FeedJob[];
  query: string;
  /** "skipped": the jobs swiped left, looked at again; a right swipe applies, a left one keeps them skipped. */
  view?: FeedView;
  mainHref?: string;
  skippedHref?: string;
  stats: { sentToday: number; inProgress: number };
  widenFilters: ReactNode;
  /** Today's set (P7): the deck shows its release, offers the next batch, then the end state. Its refill is off. */
  daily?: DailyView | null;
  /** Large screens: shown beside "You're all caught up" (the last applications sent). */
  aside?: ReactNode;
  /** Phase B (docs/payments/TDD.md 5.2): a Free user's allowance while Pro is switched on; null on Pro or off. */
  free?: { perDay: number; used: number } | null;
  /**
   * D5 (docs/journey/TDD.md 4.5, 4.6): a guest's deck, its own matches. Skip is saved on the guest (/api/guest/swipes);
   * Apply never leaves the page: the card springs back and `onApply` opens the sign-in sheet with that job pending.
   * No refill (more jobs need an account); `end` is what shows when the cards run out.
   */
  guest?: { onApply: (job: FeedJob) => void; end: ReactNode } | null;
}) {
  // Cards decided this visit stay gone; in the skipped view only the applied ones (a skipped one belongs there).
  const [initial] = useState(() => jobs.filter((job) => !(view === "skipped" ? appliedThisVisit : swipedThisVisit).has(job.id)));
  const [cards, setCards] = useState(initial);
  // The ref is the source of truth so rapid taps or key presses never act on a stale top card.
  const deck = useRef(initial);
  // Cards this deck has already dealt with, so a refill never brings one back. The skipped view keeps its own set,
  // starting from the jobs applied to this visit.
  const seen = useRef(view === "skipped" ? new Set(appliedThisVisit) : swipedThisVisit);
  const refilling = useRef(false);
  // Keys and buttons throw the card through the stage, which commits the swipe when the card is off screen.
  const stage = useRef<SwipeStageHandle>(null);
  const router = useRouter();
  const desktop = useDesktop();
  const { refresh: refreshSummary, sentToday, inProgress, waiting } = useApplicationsSummary();

  const [agent, setAgent] = useState<Toast | null>(null);
  // Wingman's side-eye after a Skip (D6), or why a swipe didn't go: said by the nav's face for a moment.
  const [note, setNote] = useState<Note | null>(null);
  // Phase B: applications counted against today's free allowance (this visit's right swipes added), and the open ask.
  const [used, setUsed] = useState(free?.used ?? 0);
  const [upgrade, setUpgrade] = useState<UpgradeReason | null>(null);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  // Past today's application cap (a swipe was refused with max_applications_per_day): an Apply springs back, no card used.
  const [capped, setCapped] = useState(false);
  // The last refill failed: an empty deck offers to try again instead of "You're all caught up".
  const [refillFailed, setRefillFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  // Where the deck is in today's set; null outside it (a filter, the skipped jobs, "Keep going", or no set today).
  const [set, setSet] = useState(daily ? { total: daily.total, released: daily.released, more: daily.more, next: daily.next } : null);
  const [releasing, setReleasing] = useState(false);
  // Today's reveal (Phase R) while unseen: what the agent did, played before the cards. Only in the default view.
  const [reveal, setReveal] = useState(view === "new" && daily?.reveal && initial.length >= 2 ? daily.reveal : null);

  // The deck's own feed address: the page's, until today's set is done and the deck carries on with the rest (rest=1).
  const [feedQuery, setFeedQuery] = useState(query);
  const restQuery = [query, "rest=1"].filter(Boolean).join("&");
  // Past today's set, in place (27 Nov): the rest of the ranked list, fetched in the background while the set's last
  // cards are on screen; empty when nothing more matches, null until asked.
  const [rest, setRest] = useState<FeedJob[] | null>(null);
  const restLoading = useRef(false);
  // That fetch failed: the end of the day counts the rest itself (DayDoneOpen) rather than trust an empty list.
  const [restFailed, setRestFailed] = useState(false);
  const [pastSet, setPastSet] = useState(false);

  function setDeck(next: FeedJob[]) {
    deck.current = next;
    setCards(next);
  }

  async function loadRest() {
    if (restLoading.current) return;
    restLoading.current = true;
    try {
      const response = await fetch(`/api/jobs?${restQuery}`, { cache: "no-store" });
      if (!response.ok) throw new Error("rest failed");
      const body = (await response.json()) as { jobs: FeedJob[] };
      setRest(body.jobs.filter((job) => !seen.current.has(job.id) && !deck.current.some((card) => card.id === job.id)));
    } catch {
      setRestFailed(true);
      setRest([]);
    }
  }

  // Today's set with no batch left: fetch what follows it once its last cards are near, and when the set is done carry
  // on with those cards (no reload, no button); nothing more to show keeps the day's end screen.
  const setDone = Boolean(set && !set.more && cards.length === 0);
  useEffect(() => {
    if (set && !set.more && cards.length <= REFILL_BELOW) void loadRest();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadRest guards itself; it runs once per deck
  }, [set, cards.length]);
  useEffect(() => {
    if (!setDone || !rest || rest.length === 0) return;
    const fresh = rest.filter((job) => !seen.current.has(job.id));
    if (fresh.length === 0) return;
    setFeedQuery(restQuery);
    setSet(null);
    setPastSet(true);
    setDeck(fresh);
    setRest(null);
  }, [setDone, rest, restQuery]);

  async function refill() {
    if (refilling.current) return;
    refilling.current = true;
    try {
      const response = await fetch(`/api/jobs?${feedQuery}`, { cache: "no-store" });
      if (!response.ok) {
        setRefillFailed(true);
        return;
      }
      const body = (await response.json()) as { jobs: FeedJob[] };
      const have = new Set(deck.current.map((job) => job.id));
      const fresh = body.jobs.filter((job) => !have.has(job.id) && !seen.current.has(job.id));
      setRefillFailed(false);
      if (fresh.length > 0) setDeck([...deck.current, ...fresh]);
    } catch {
      // The deck still works with what it has; try again on the next swipe (or "Try again" once it is empty).
      setRefillFailed(true);
    } finally {
      refilling.current = false;
    }
  }

  /**
   * "4 more": asks for the next batch from where this deck stands. Another tab or a refresh may have released it
   * already; the server then answers with the current release (409), shown the same way, so no batch is skipped.
   */
  async function releaseNext() {
    if (!set || releasing) return;
    setReleasing(true);
    try {
      const response = await fetch("/api/daily-set", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from: set.released }),
      });
      const body = (await response.json().catch(() => ({}))) as { set?: DailyView };
      if (body.set) {
        const next = body.set;
        setSet({ total: next.total, released: next.released, more: next.more, next: next.next });
        setDeck(next.jobs.filter((job) => !seen.current.has(job.id)));
      } else if (response.status === 404) {
        // No set any more (the fields changed and too few jobs fit): the ranked list instead.
        window.location.reload();
      } else {
        toast.error("Couldn't get the next jobs", { description: "Check your connection and try again." });
      }
    } catch {
      toast.error("Couldn't get the next jobs", { description: "Check your connection and try again." });
    } finally {
      setReleasing(false);
    }
  }

  /** Changes this right swipe's toast only; a newer swipe has replaced it otherwise. */
  function updateToast(key: number | null, change: (current: Toast) => Toast) {
    if (key === null) return;
    setAgent((current) => (current && current.key === key ? change(current) : current));
  }

  function putBack(job: FeedJob) {
    seen.current.delete(job.id);
    unmarkSwiped(job.id);
    setDeck([job, ...deck.current.filter((card) => card.id !== job.id)]);
  }

  async function send(job: FeedJob, direction: "left" | "right", toastKey: number | null) {
    const hideToast = () => updateToast(toastKey, (current) => ({ ...current, visible: false }));
    try {
      const response = await fetch(guest ? "/api/guest/swipes" : "/api/swipes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: job.id, direction }),
      });
      const body = (await response.json().catch(() => ({}))) as { blocked?: string; error?: string; applicationId?: string };
      if (guest && response.status === 401) {
        // The guest is gone (its day is up, or started over in another tab): the upload says so.
        window.location.replace("/onboarding/resume");
        return;
      }
      if (response.status === 429) {
        // The queue is full. Nothing was saved, so the card goes back on top.
        putBack(job);
        hideToast();
        setNote({ key: ++toastKeys, visible: true, expression: "sad", text: "I'm busy right now.", detail: "Several applications are on the way. Swipe again in a minute.", ms: TOAST_AFTER_STOP_MS });
        return;
      }
      if (response.status === 400 && body.error === "profile_required") {
        putBack(job);
        hideToast();
        setNote({ key: ++toastKeys, visible: true, expression: "sad", text: "Finish your profile first.", detail: "I need your resume before I can apply.", ms: TOAST_AFTER_STOP_MS });
        return;
      }
      if (response.status === 403 && body.blocked) {
        const blocked = body.blocked;
        // Today's cap: every Apply from here would be refused too, so the next ones are held on the deck (onHold).
        if (blocked === "max_applications_per_day") setCapped(true);
        // Held back by a rule: the toast says so itself, with the application to look at when there is one.
        updateToast(toastKey, (current) => withStatus({ ...current, id: body.applicationId ?? null }, "blocked", blocked));
        return;
      }
      if (response.status === 402 && body.blocked === "free_plan_daily_limit") {
        // Today's free applications are used (Tinder's out-of-likes): nothing was saved, so the card comes back on top
        // and the ask is about this job; it is remembered so Pro can send it first (TDD 5.2, steps 2 and 6).
        putBack(job);
        hideToast();
        const perDay = free?.perDay ?? used;
        setUsed(perDay);
        setNote({ key: ++toastKeys, visible: true, expression: "sleepy", text: "That's today's free applications.", detail: "This job is kept for you.", ms: TOAST_AFTER_STOP_MS });
        rememberPendingApply({ jobId: job.id, title: job.title, company: job.company });
        setUpgrade({ kind: "swipe", job: { id: job.id, title: job.title, company: job.company }, freePerDay: perDay });
        setUpgradeOpen(true);
        return;
      }
      if (response.status === 409 && body.error === "already_swiped") {
        hideToast();
        return;
      }
      if (!response.ok) throw new Error("save failed");
      if (direction === "right" && body.applicationId) {
        const id = body.applicationId;
        updateToast(toastKey, (current) => ({ ...current, id }));
        // The new application counts at once: the end of the set lists it as being filled in.
        refreshSummary();
        setUsed((count) => count + 1);
      }
    } catch {
      // Nothing was saved: put the card back on top so the user can try again.
      putBack(job);
      if (toastKey !== null) updateToast(toastKey, (current) => withStatus(current, "failed", null, "Couldn't save that swipe. It's back on top."));
      else setNote({ key: ++toastKeys, visible: true, expression: "sad", text: "Couldn't save that swipe.", detail: `${job.company} is back on top.`, ms: TOAST_AFTER_STOP_MS });
    }
  }

  function swipe(direction: Direction, id?: string) {
    const job = deck.current[0];
    if (!job) return;
    // The thrown card is no longer on top (a failed save put another back while it flew): nothing to commit.
    if (id !== undefined && id !== job.id) return;
    // A guest's Apply is held by the stage (onHold) and never committed; this is only a guard.
    if (guest && direction === "right") return;
    seen.current.add(job.id);
    swipedThisVisit.add(job.id);
    if (direction === "right") appliedThisVisit.add(job.id);
    setDeck(deck.current.slice(1));
    let toastKey: number | null = null;
    if (direction === "right") {
      // The toast comes at once ("Getting ready to apply"); the application id joins it when the swipe is saved.
      toastKey = ++toastKeys;
      const started = Date.now();
      setAgent({ key: toastKey, id: null, company: job.company, stage: 0, status: "queued", error: null, started, hideAt: started + TOAST_LIVE_MAX_MS, visible: true, score: job.score, reacting: true });
    } else if (view !== "skipped") {
      // A Skip gets the side-eye for a moment (D6); in the skipped view a left swipe changes nothing, so it says nothing.
      setNote({ key: ++toastKeys, visible: true, expression: reactionFace({ kind: "skip" }), text: reactionLine({ kind: "skip" }, job.company), ms: REACTION_MS });
    }
    // In the skipped view a left swipe keeps the job skipped: there is nothing new to save.
    if (!(view === "skipped" && direction === "left")) void send(job, direction, toastKey);
    // Inside today's set the deck holds just the release: nothing is fetched until "4 more" (what follows the set is
    // fetched by loadRest above).
    if (!set && !guest && deck.current.length <= REFILL_BELOW) void refill();
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      // A held key does not throw card after card, and Alt+← stays the browser's Back (any modifier is left alone).
      if (event.repeat || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
      // Arrow keys inside a menu, a list box or editable text move there, not the deck.
      if (target instanceof Element && target.closest('[role="menu"],[role="listbox"],[contenteditable]:not([contenteditable="false"])')) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        stage.current?.fling("left");
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        stage.current?.fling("right");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The after-swipe card follows the real application to its outcome: waiting, reading, filling, then sent, needs you
  // or didn't go through. It polls only while the agent is still working and the card is on screen.
  const agentKey = agent?.key ?? null;
  const pollId = agent && agent.visible && statusMeta(agent.status).live ? agent.id : null;
  useEffect(() => {
    if (!pollId) return;
    let stopped = false;
    async function tick() {
      if (stopped) return;
      try {
        const response = await fetch(`/api/applications/${pollId}`, { cache: "no-store" });
        if (stopped || !response.ok) return;
        const body = (await response.json()) as { status: string; error?: string | null };
        setAgent((current) => (current && current.id === pollId ? withStatus(current, body.status, body.error ?? null) : current));
        // Sent: ask the shell now, so its "Sent to X" toast follows this one without waiting for its next poll.
        if (body.status === "submitted") refreshSummary();
      } catch {
        // Keep showing the last stage; the Applications tab has the full story.
      }
    }
    void tick();
    const poll = setInterval(() => void tick(), TOAST_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(poll);
    };
  }, [pollId, refreshSummary]);

  // Hides the card at its hide time; a new status sets a new time and re-arms this.
  const hideAt = agent?.visible ? agent.hideAt : null;
  useEffect(() => {
    if (hideAt === null || agentKey === null) return;
    const key = agentKey;
    const timer = setTimeout(() => {
      setAgent((current) => (current && current.key === key ? { ...current, visible: false } : current));
    }, Math.max(0, hideAt - Date.now()));
    return () => clearTimeout(timer);
  }, [agentKey, hideAt]);

  // Wingman's reaction (D6) holds for a moment, then the application's own words take over; a Skip's note just leaves.
  const reactingKey = agent?.reacting ? agent.key : null;
  useEffect(() => {
    if (reactingKey === null) return;
    const timer = setTimeout(() => {
      setAgent((current) => (current && current.key === reactingKey ? { ...current, reacting: false } : current));
    }, REACTION_MS);
    return () => clearTimeout(timer);
  }, [reactingKey]);
  const noteKey = note?.visible ? note.key : null;
  const noteMs = note?.ms ?? REACTION_MS;
  useEffect(() => {
    if (noteKey === null) return;
    const timer = setTimeout(() => {
      setNote((current) => (current && current.key === noteKey ? { ...current, visible: false } : current));
    }, noteMs);
    return () => clearTimeout(timer);
  }, [noteKey, noteMs]);

  // The nav's face says it (no toast of the feed's own); leaving the feed takes the words away.
  const says = useMemo(() => sayFor(agent, note), [agent, note]);
  useEffect(() => say(says), [says]);
  useEffect(() => () => say(null), []);

  // The swipe hint (design/daily-reveal.html `teach`): when the cards first show (after the reveal, if one plays), the
  // top card sways towards Apply and Skip so it is clear it can be swiped. Once a day per device; never with reduced
  // motion. Marked in the timer, so a development double run of this effect still plays it once.
  const showingCards = !reveal && cards.length > 0;

  // From 1024 px up the column (count, cards, buttons, the keys hint) stays on screen beside the job's page, so the
  // card gets the height that fits under where the column starts: the buttons never cover it, and nothing is cut off at
  // the bottom of a short window (1280x720). The start is taken at the top of the page, before the column sticks.
  const column = useRef<HTMLDivElement>(null);
  const columnTop = useRef<number | null>(null);
  const [deckCard, setDeckCard] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!desktop || !showingCards) return;
    function fit() {
      const node = column.current;
      const card = node?.querySelector<HTMLElement>("[data-deck-top]");
      if (!node || !card) return;
      if (window.scrollY === 0 || columnTop.current === null) columnTop.current = node.getBoundingClientRect().top + window.scrollY;
      const others = node.offsetHeight - card.offsetHeight;
      const room = Math.floor(window.innerHeight - columnTop.current - DECK_BOTTOM_PX - others);
      setDeckCard(Math.max(DECK_CARD_MIN, Math.min(DECK_CARD_MAX, room)));
    }
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [desktop, showingCards]);
  const hinted = useRef(false);
  useEffect(() => {
    if (!showingCards || hinted.current) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setTimeout(() => {
      hinted.current = true;
      const today = new Date().toLocaleDateString("en-CA");
      try {
        if (localStorage.getItem(HINT_KEY) === today) return;
        localStorage.setItem(HINT_KEY, today);
      } catch {
        // Storage blocked: the hint plays once per visit instead.
      }
      stage.current?.nudge();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [showingCards]);

  if (reveal) {
    return (
      <DailyReveal
        picks={cards.map(revealPick)}
        stats={reveal.stats}
        full={reveal.full}
        // Seen once the arc is shown: it does not play again today, on any device. A failed call only replays it once.
        onSeen={() => void fetch("/api/daily-set/reveal", { method: "POST" }).catch(() => undefined)}
        // The deck starts at the card the user brought to the front, the rest in their order after it.
        onOpen={(index) => {
          if (index > 0) setDeck([...deck.current.slice(index), ...deck.current.slice(0, index)]);
          setReveal(null);
        }}
      />
    );
  }

  const top = cards[0];
  const next = cards[1];
  const after = cards[2];

  const limited = Boolean(free && used >= free.perDay);
  const upgradeNode = upgrade ? <UpgradeSheet open={upgradeOpen} onOpenChange={setUpgradeOpen} reason={upgrade} /> : null;

  if (!top && guest) return <>{guest.end}</>;

  if (!top && view === "skipped") {
    return (
      <>
        <EmptyState
          art={<DeckDoneArt />}
          title="That's every job you skipped"
          text="Anything you skipped again stays here. New jobs land in your feed through the day."
          actions={
            <Link href={mainHref} className={buttonVariants({ variant: "primary", size: "xl", className: "w-full" })}>
              Back to your feed
            </Link>
          }
        />
      </>
    );
  }

  if (!top && set?.more) {
    const count = set.next > 0 ? set.next : 4;
    return (
      <>
        <EmptyState
          art={<DeckDoneArt />}
          title={`${set.released} of today's ${set.total} picks done`}
          text={`${set.total - set.released} more ${set.total - set.released === 1 ? "pick is" : "picks are"} left today.`}
          actions={
            <Button variant="primary" size="xl" className="w-full" disabled={releasing} onClick={() => void releaseNext()}>
              {releasing ? "Loading…" : count === 1 ? "Show the last pick" : `Show next ${count}`}
            </Button>
          }
        />
      </>
    );
  }

  if (!top && set) {
    // The set is done and what follows it is still on its way: a moment of the card skeleton, not the end screen.
    if (!set.more && (rest === null || rest.length > 0)) {
      return (
        <>
          <div className="flex flex-1 flex-col justify-center px-5" aria-busy="true" aria-label="Loading more jobs">
            <JobCardSkeleton />
          </div>
        </>
      );
    }
    return (
      <>
        <DayDone
          total={set.total}
          sent={sentToday ?? stats.sentToday}
          filling={inProgress ?? stats.inProgress}
          waiting={waiting?.length ?? 0}
          freePerDay={limited && free ? free.perDay : null}
          read={daily?.read ?? null}
          rest={restFailed ? null : (rest?.length ?? null)}
        />
      </>
    );
  }

  if (!top && refillFailed) {
    // The deck ran out while more jobs could not be fetched: not "all caught up", just a retry.
    return (
      <EmptyState
        art={<DeckDoneArt />}
        title="Couldn't load more jobs"
        text="Check your connection and try again."
        actions={
          <Button
            variant="primary"
            size="xl"
            className="w-full"
            disabled={retrying}
            onClick={() => {
              setRetrying(true);
              void refill().finally(() => setRetrying(false));
            }}
          >
            {retrying ? "Loading…" : "Try again"}
          </Button>
        }
      />
    );
  }

  if (!top) {
    return (
      <div className="lg:grid lg:grid-cols-[25rem_minmax(0,1fr)] lg:items-start lg:gap-16 lg:pt-10">
        <SleepyEnd
          title="You're all caught up."
          line="You've seen every match for now. New jobs land through the day, and I'll have them sorted."
          read={daily?.read ?? null}
          extra={
            <>
              <SoftChip>{sentToday ?? stats.sentToday} sent today</SoftChip>
              <SoftChip>{inProgress ?? stats.inProgress} in progress</SoftChip>
            </>
          }
        >
          <Link href="/applications" className={buttonVariants({ variant: "primary", size: "xl", className: "w-full" })}>
            See my applications
          </Link>
          {/* The jobs skipped on the way are the next thing worth a look (owner, 1 Nov). */}
          <Link href={skippedHref} className={buttonVariants({ variant: "line", size: "lg", className: "w-full" })}>
            Look at the jobs you skipped
          </Link>
          {widenFilters}
        </SleepyEnd>
        {aside}
      </div>
    );
  }

  return (
    // From 1024 px up (design/desktop.html): the card and its buttons stay put on the left, the job's page scrolls beside them.
    <div className="flex min-h-0 flex-1 flex-col justify-center gap-6 px-5 pb-0 lg:grid lg:grid-cols-[25rem_minmax(0,1fr)] lg:items-start lg:justify-normal lg:gap-16 lg:pt-4 lg:pb-16">
      <div ref={column} className="flex flex-col gap-6 lg:sticky lg:top-26" style={deckCard ? ({ "--deck-card": `${deckCard}px` } as CSSProperties) : undefined}>
      {/* Capture phase: the card's "See details" link stops the click from bubbling to the stage, not from here. */}
      <div
        className="flex flex-col"
        onClickCapture={(event) => {
          if ((event.target as Element).closest('a[href^="/jobs/"]')) markOpenedFromFeed(top.id);
        }}
      >
        {set ? (
          <p className="m-0 flex h-6 items-center type-meta text-muted-foreground" aria-live="polite">
            {/* Just today's jobs, no counter (owner, 20 Nov: no "1 of 12"). */}
            Today&apos;s jobs
          </p>
        ) : (
          <StackCount total={cards.length} label={guest ? "that fit you" : view === "skipped" ? "you skipped" : pastSet ? "more that match you" : "in your feed"} />
        )}
        <SwipeStage
          ref={stage}
          top={{ id: top.id, source: top.source, card: cardData(top, feedQuery, Boolean(guest)) }}
          next={next ? { id: next.id, card: cardData(next, feedQuery, Boolean(guest)) } : undefined}
          after={after ? { id: after.id, card: cardData(after, feedQuery, Boolean(guest)) } : undefined}
          onCommit={swipe}
          onHold={
            guest
              ? (direction) => {
                  if (direction !== "right") return false;
                  guest.onApply(top);
                  return true;
                }
              : capped
                ? (direction) => {
                    if (direction !== "right") return false;
                    setNote({ key: ++toastKeys, visible: true, expression: "sleepy", text: "That's all for today.", detail: "Your agent starts again at midnight UTC.", ms: TOAST_AFTER_STOP_MS });
                    return true;
                  }
                : undefined
          }
          onOpen={
            guest
              ? undefined
              : () => {
                  markOpenedFromFeed(top.id);
                  router.push(jobHref(top.id, feedQuery));
                }
          }
        />
      </div>
      <p className="m-0 hidden text-center type-meta text-muted-foreground md:block">Use the left and right arrow keys to skip or apply.</p>
      </div>
      {desktop ? <JobPane key={top.id} job={top} href={guest ? undefined : jobHref(top.id, feedQuery)} /> : null}
      {upgradeNode}
    </div>
  );
}

/** What happened to the day's jobs: sent, being filled in, needing the user (the shell's live counts). */
function DayTally({ total, sent, filling, waiting, className }: { total: number; sent: number; filling: number; waiting: number; className?: string }) {
  return (
    <div className={className ?? "mt-6 flex flex-col gap-3 border-t border-line pt-6"} aria-live="polite">
      {sent > 0 ? (
        <p className="m-0 flex items-center gap-3 type-body">
          <Icon name="check" size={24} className="flex-none" />
          {sent} sent
        </p>
      ) : null}
      {filling > 0 ? (
        <p className="m-0 flex items-center gap-3 type-body">
          <span className="w-6 flex-none">
            <SegmentedProgress count={3} done={2} thickness={4} className="gap-0.5 motion-safe:[&>[data-lit]]:animate-pulse" />
          </span>
          {filling} being filled in
        </p>
      ) : null}
      {waiting > 0 ? (
        <p className="m-0 flex items-center gap-3 type-body">
          <Icon name="info" size={24} className="flex-none" />
          {waiting} {waiting === 1 ? "needs" : "need"} you
        </p>
      ) : null}
      {sent + filling + waiting === 0 ? <p className="m-0 type-body text-muted-foreground">You skipped all {total}.</p> : null}
    </div>
  );
}

/**
 * The end of the day's set (design/daily-reveal.html, the end screen): what happened to the day's jobs, from the
 * shell's live counts, so an application sent while this is on screen moves from "being filled in" to "sent".
 * Phase B: once a Free user's applications for today are used, the end of the set is the ask instead (DayDoneFree).
 */
function DayDone({ total, sent, filling, waiting, freePerDay, read, rest }: { total: number; sent: number; filling: number; waiting: number; freePerDay: number | null; read: number | null; rest: number | null }) {
  if (freePerDay !== null) return <DayDoneFree total={total} sent={sent} filling={filling} waiting={waiting} freePerDay={freePerDay} />;
  return <DayDoneOpen total={total} sent={sent} filling={filling} waiting={waiting} read={read} rest={rest} />;
}

/** What happened to the day's jobs, in one sentence: "3 sent today, 1 being filled in." */
function dayWords({ total, sent, filling, waiting }: { total: number; sent: number; filling: number; waiting: number }) {
  if (sent + filling + waiting === 0) return `You skipped all ${total}.`;
  const parts = [sent > 0 ? `${sent} sent today` : null, filling > 0 ? `${filling} being filled in` : null, waiting > 0 ? `${waiting} ${waiting === 1 ? "needs" : "need"} you` : null];
  const said = parts.filter(Boolean).join(", ");
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}.`;
}

/**
 * The end of the list (D6, design/personality-app.html section 10): Wingman sleepy, the line, and the sticker's caption
 * "Me after reading N jobs for you" (N from today's set's stats; without them, no number). Calm, never pushy.
 */
function SleepyEnd({ title, line, read, extra, children }: { title: string; line: ReactNode; read: number | null; extra?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col px-6 pb-6 lg:mx-auto lg:min-h-[calc(100dvh-12rem)] lg:w-full lg:max-w-100 lg:px-0">
      <div className="my-auto flex flex-col items-center py-8 text-center">
        <WingmanFace expression="sleepy" size={76} label="Wingman, sleepy" />
        <h1 className="m-0 mt-5 type-heading">{title}</h1>
        <p className="m-0 mt-1.5 max-w-72 type-body text-pretty text-muted-foreground" aria-live="polite">{line}</p>
        <p className="m-0 mt-4 rounded-control bg-sunk px-3 py-2.5 type-body font-medium" data-sticker="sleepy">
          Me after reading {read ? `${read.toLocaleString("en-IN")} jobs` : "every job"} for you.
        </p>
        {extra ? <div className="mt-5 flex flex-wrap justify-center gap-2">{extra}</div> : null}
      </div>
      <div className="flex flex-col gap-2">{children}</div>
    </div>
  );
}

function DayDoneOpen({ total, sent, filling, waiting, read, rest }: { total: number; sent: number; filling: number; waiting: number; read: number | null; rest: number | null }) {
  // Past today's set (X1): the rest of the ranked list that matches, so the end of the set is never a dead end. The deck
  // has usually counted it already (`rest`, its own fetch of that list); only when that failed is it fetched here. Null
  // while counting or when the count failed: the button stays hidden.
  const [fetched, setMore] = useState<number | null>(null);
  const more = rest ?? fetched;
  useEffect(() => {
    if (rest !== null) return;
    let live = true;
    fetch("/api/jobs?rest=1")
      .then((response) => (response.ok ? (response.json() as Promise<{ jobs?: unknown[] }>) : null))
      .then((body) => {
        if (live && body?.jobs) setMore(body.jobs.length);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [rest]);
  return (
    <SleepyEnd title="That's today's list." line={`${dayWords({ total, sent, filling, waiting })} New ones land tomorrow morning, and I'll have them sorted.`} read={read}>
        {more ? (
          <Link href="/feed?rest=1" className={buttonVariants({ variant: "primary", size: "xl", className: "w-full" })}>
            Keep going: {more} more that {more === 1 ? "matches" : "match"} you
          </Link>
        ) : null}
        <Link href="/applications" className={buttonVariants({ variant: more ? "line" : "primary", size: "xl", className: "w-full" })}>
          See my applications
        </Link>
    </SleepyEnd>
  );
}

/**
 * Phase B (docs/payments/TDD.md 5.2 step 3, design/pro.html 3): today's free applications are used. What happened to
 * the 12, then the jobs Pro unlocks (the count, the best four, "See all"), and one ask with the free refill time.
 */
function DayDoneFree({ total, sent, filling, waiting, freePerDay }: { total: number; sent: number; filling: number; waiting: number; freePerDay: number }) {
  const [asking, setAsking] = useState(false);
  const [locked, setLocked] = useState<MatchRow | null>(null);
  const matches = useProMatches(true);
  const refill = useRefillWords(true);
  const reason: UpgradeReason = locked ? { kind: "swipe", job: { id: locked.id, title: locked.title, company: locked.company }, freePerDay } : { kind: "done", freePerDay };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 px-6 pt-1">
        <h1 className="m-0 type-heading">That&apos;s today&apos;s list.</h1>
        <DayTally total={total} sent={sent} filling={filling} waiting={waiting} className="mt-4 flex flex-col gap-3" />
        {matches !== null ? (
          <UnlockedJobs
            jobs={matches?.jobs ?? []}
            total={matches?.total ?? 0}
            loading={matches === undefined}
            onLock={(job) => {
              rememberPendingApply({ jobId: job.id, title: job.title, company: job.company });
              setLocked(job);
              setAsking(true);
            }}
          />
        ) : null}
      </div>
      <div className="sticky bottom-0 z-10 flex flex-none flex-col border-t border-line bg-background px-6 pt-2.5 pb-[max(8px,env(safe-area-inset-bottom))] lg:pb-2">
        <Button variant="primary" size="xl" className="w-full" onClick={() => setAsking(true)}>
          Keep applying with Pro
        </Button>
        <Link href="/applications" className={buttonVariants({ variant: "quiet", size: "text", className: "w-full" })}>
          See applications
        </Link>
        {refill ? (
          <p className="m-0 flex items-center justify-center gap-1.5 type-meta text-muted-foreground">
            <Icon name="clock" size={16} />
            {freePerDay} more free at {refill}
          </p>
        ) : null}
      </div>
      <UpgradeSheet
        open={asking}
        onOpenChange={(next) => {
          setAsking(next);
          if (!next) setLocked(null);
        }}
        reason={reason}
      />
    </div>
  );
}
