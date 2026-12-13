"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ApplicationActions } from "@/components/application-actions";
import { useApplicationsSummary } from "@/components/applications-summary";
import { buttonVariants } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { Button } from "@/components/ui/button";
import { Eyebrow, Skeleton } from "@/components/ui/eyebrow";
import { FieldError } from "@/components/ui/field";
import { EmptyState } from "@/components/patterns/content";
import { DeckEmptyArt } from "@/components/patterns/drawings";
import { FailedRow, NeedsRow, ProgressRow, SentRow } from "@/components/patterns/application-row";
import { explainOutcome } from "@/lib/explain";
import { GROUP_TABS, STAGES, statusMeta, type StatusGroup } from "@/lib/status-meta";

type Row = {
  id: string;
  status: string;
  error: string | null;
  title: string;
  company: string;
  logoUrl?: string | null;
  location: string;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
  waitingFor: "code" | "answers" | null;
  ahead?: number | null;
  applyUrl?: string | null;
};

// Held back because the agent can't apply on that form: the user can, on the posting.
const APPLY_YOURSELF = ["unsafe_form_url", "board_not_supported"];

type Tab = "all" | StatusGroup;

const RUNNING = ["queued", "inspecting", "filling"];
const SECTION_TITLE: Record<StatusGroup, string> = { needs: "Needs you", progress: "In progress", sent: "Sent", failed: "Didn't go through" };
const SECTION_ORDER: StatusGroup[] = ["needs", "progress", "sent", "failed"];

/** "4m ago", "2h ago", "3d ago". */
function short(iso: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** "today, 10:42", "yesterday", "8 Oct". */
function day(iso: string) {
  const date = new Date(iso);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const time = date.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  if (date.getTime() >= startOfToday) return `today, ${time}`;
  if (date.getTime() >= startOfToday - 86_400_000) return "yesterday";
  return date.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

function progressLabel(row: Row) {
  const stage = statusMeta(row.status).stage ?? 0;
  // No queue counts: "Up next" while others are ahead of it, the agent's own words once it starts (24 Oct, owner).
  if (row.status === "queued" && row.ahead != null && row.ahead > 0) return "Up next";
  return STAGES[stage];
}

type Page = { applications: Row[]; counts: Record<string, number> | null; nextCursor: string | null };

// The last first page per group, kept while the tab is open: coming back to the list shows it at once, and the fresh
// copy replaces it a moment later (the list always reloads on arrival).
const lastFirst = new Map<string, Page>();

/** The API's page of finished applications for a tab: Sent and Didn't go through page their own; the rest page all. */
function pageGroup(tab: Tab) {
  return tab === "sent" || tab === "failed" ? tab : "all";
}

export function ApplicationsList() {
  // The application open beside the list on a large screen (design/desktop.html): its row is outlined.
  const pathname = usePathname();
  // The first page (everything active, the newest finished, the counts) and the finished pages loaded after it.
  const [first, setFirst] = useState<Page | null>(() => lastFirst.get("all") ?? null);
  const [more, setMore] = useState<{ rows: Row[]; cursor: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  // True after switching to a tab that pages another group, until its own first page arrives: the rows already loaded
  // are filtered at once meanwhile, but Show more waits (the old cursor belongs to the other group).
  const [stale, setStale] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<Tab>("all");
  // Bumped after a cancel or retry so the list reloads and starts polling again.
  const [version, setVersion] = useState(0);
  const group = pageGroup(tab);
  // The group on screen now, for a Show more answer that arrives after the user switched to another group.
  const groupRef = useRef(group);
  useEffect(() => {
    groupRef.current = group;
  }, [group]);

  // The shell polls every 5 s (components/applications-summary.tsx). When any of the user's applications changes (one
  // started, sent, failed, waiting on the user or on their email, from this tab, another, or WhatsApp), the list loads
  // again, so it never waits for a refresh.
  const summary = useApplicationsSummary();
  const pulse = summary.changedAt;
  const [seenPulse, setSeenPulse] = useState(pulse);
  if (pulse !== seenPulse) {
    setSeenPulse(pulse);
    if (seenPulse !== null) setVersion((current) => current + 1);
  }

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;

    async function load(tick = false) {
      // A hidden tab skips its polling ticks; it loads again once the user is back on it.
      if (tick && document.hidden) {
        timer = window.setTimeout(() => void load(true), 3000);
        return;
      }
      try {
        const response = await fetch(`/api/applications?group=${group}`, { cache: "no-store" });
        if (!response.ok) throw new Error("bad status");
        const body = (await response.json()) as Page;
        if (stopped) return;
        setFirst(body);
        lastFirst.set(group, body);
        setStale(false);
        setFailed(false);
        // Keep polling only while something is still running; pages loaded with Show more are kept.
        if (body.applications.some((row) => RUNNING.includes(row.status))) timer = window.setTimeout(() => void load(true), 3000);
      } catch {
        if (stopped) return;
        setFailed(true);
        // Try again shortly rather than never.
        timer = window.setTimeout(() => void load(true), 5000);
      }
    }

    void load();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [version, group]);

  // A tab that pages a different group starts again from its first page; the rows on screen filter instantly meanwhile.
  function selectTab(next: Tab) {
    if (pageGroup(next) !== group) {
      setMore(null);
      setMoreFailed(false);
      setStale(true);
    }
    setTab(next);
  }

  async function showMore() {
    const cursor = more ? more.cursor : first?.nextCursor;
    if (!cursor) return;
    const asked = group;
    setLoadingMore(true);
    setMoreFailed(false);
    try {
      const response = await fetch(`/api/applications?group=${asked}&cursor=${encodeURIComponent(cursor)}`, { cache: "no-store" });
      if (!response.ok) throw new Error("bad status");
      const body = (await response.json()) as Page;
      // The user switched to a tab that pages another group meanwhile: this page belongs to the old one.
      if (groupRef.current !== asked) return;
      setMore((current) => ({ rows: [...(current?.rows ?? []), ...body.applications], cursor: body.nextCursor }));
    } catch {
      if (groupRef.current === asked) setMoreFailed(true);
    } finally {
      setLoadingMore(false);
    }
  }

  // The first page wins over a later page for the same application (it is the fresher copy).
  const rows = first ? [...first.applications, ...(more?.rows ?? []).filter((row) => !first.applications.some((fresh) => fresh.id === row.id))] : null;
  const nextCursor = more ? more.cursor : (first?.nextCursor ?? null);

  if (failed && !rows) {
    return (
      <div className="px-5 pt-4">
        <FieldError>Could not load your applications.</FieldError>
        <Button
          variant="line"
          size="lg"
          className="mt-3 w-full"
          onClick={() => {
            setFailed(false);
            setVersion((value) => value + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  }
  if (!rows) {
    return (
      <div className="flex flex-col gap-3 px-5 pt-4" aria-busy="true" aria-label="Loading your applications">
        <div className="flex gap-2">
          {[0, 1, 2].map((n) => (
            <Skeleton key={n} className="h-10 w-24 rounded-full" />
          ))}
        </div>
        {[0, 1, 2].map((n) => (
          <Skeleton key={n} className="h-24 rounded-card" />
        ))}
      </div>
    );
  }

  const changed = () => setVersion((value) => value + 1);
  const groups = Object.fromEntries(SECTION_ORDER.map((group) => [group, rows.filter((row) => statusMeta(row.status).group === group)])) as Record<
    StatusGroup,
    Row[]
  >;
  // Counts are over all the user's applications (from the server), not only the pages loaded so far.
  const counted: Record<StatusGroup, number> = { needs: 0, progress: 0, sent: 0, failed: 0 };
  for (const [status, count] of Object.entries(first?.counts ?? {})) counted[statusMeta(status).group] += count;
  const counts: Record<Tab, number> = { all: counted.needs + counted.progress + counted.sent + counted.failed, ...counted };
  const sections = SECTION_ORDER.filter((group) => (tab === "all" || tab === group) && groups[group].length > 0);

  function rowFor(row: Row) {
    const href = `/applications/${row.id}`;
    const current = pathname === href;
    const group = statusMeta(row.status).group;
    if (group === "needs") {
      const code = row.waitingFor === "code";
      // Submit may have gone out unconfirmed: the user checks their email (the actions below say which it was).
      const verify = row.status === "pending_verification";
      return (
        <NeedsRow
          key={row.id}
          href={href}
          current={current}
          company={row.company}
          logoUrl={row.logoUrl}
          role={row.title}
          when={short(row.updatedAt)}
          ask={verify ? "Your agent pressed Submit, but the job board didn't confirm it. Check your email for their confirmation." : code ? "The job board emailed you a code. Your agent needs it to send this." : "Your agent needs an answer only you can give."}
          cta={verify ? "See what happened" : code ? "Enter code" : "Answer"}
          actions={<ApplicationActions id={row.id} status={row.status} company={row.company} onChanged={changed} />}
        />
      );
    }
    if (group === "progress") {
      return (
        <ProgressRow
          key={row.id}
          href={href}
          current={current}
          company={row.company}
          logoUrl={row.logoUrl}
          role={row.title}
          stage={statusMeta(row.status).stage ?? 0}
          label={progressLabel(row)}
          actions={<ApplicationActions id={row.id} status={row.status} company={row.company} onChanged={changed} />}
        />
      );
    }
    if (group === "sent") return <SentRow key={row.id} href={href} current={current} company={row.company} logoUrl={row.logoUrl} role={row.title} when={day(row.submittedAt ?? row.createdAt)} />;
    const outcome = explainOutcome(row.status, row.error, row.waitingFor);
    return (
      <FailedRow
        key={row.id}
        href={href}
        current={current}
        company={row.company}
        logoUrl={row.logoUrl}
        role={row.title}
        reason={outcome.headline}
        action={
          ["failed", "cancelled"].includes(row.status) ? (
            <ApplicationActions id={row.id} status={row.status} company={row.company} onChanged={changed} />
          ) : row.status === "blocked" && row.applyUrl && APPLY_YOURSELF.includes((row.error ?? "").trim()) ? (
            <a href={row.applyUrl} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "underline", size: "text", className: "h-auto min-h-9 max-w-21 text-center text-sm leading-tight whitespace-normal" })}>
              Open the posting
            </a>
          ) : undefined
        }
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="group" aria-label="Show" className="flex flex-none gap-2 overflow-x-auto px-5 pt-4 pb-3 lg:flex-wrap lg:overflow-x-visible">
        {GROUP_TABS.map((item) => (
          <Chip key={item.id} shape="tab" selected={tab === item.id} count={counts[item.id]} onClick={() => selectTab(item.id)}>
            {item.label}
          </Chip>
        ))}
      </div>

      {rows.length === 0 && counts.all === 0 ? (
        <EmptyState
          art={<DeckEmptyArt />}
          title="No applications yet"
          text="Swipe right on a job and it shows up here, with everything we filled in."
          actions={
            <Link href="/feed" className={buttonVariants({ variant: "primary", size: "xl", className: "w-full" })}>
              Go to the feed
            </Link>
          }
        />
      ) : sections.length === 0 && stale && (counts[tab] ?? 0) > 0 ? (
        // The tab's own rows are still loading (they live in another group's pages): show their shape, not "Nothing here"
        // (e2e finding 6: Sent → Didn't go through showed the empty state for up to 1.5 s).
        <div aria-busy="true" aria-label="Loading applications" className="flex flex-col gap-3">
          {[1, 2].map((n) => (
            <Skeleton key={n} className="h-24 rounded-card" />
          ))}
        </div>
      ) : sections.length === 0 ? (
        <EmptyState
          art={<DeckEmptyArt />}
          title="Nothing here"
          text="No applications in this group right now."
          actions={
            <Button variant="line" size="lg" className="w-full" onClick={() => selectTab("all")}>
              Show all
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-5.5 px-5 pt-1 pb-6">
          {sections.map((group) => (
            <section key={group} className="flex flex-col gap-2.5" aria-label={SECTION_TITLE[group]}>
              <Eyebrow as="h2">
                {SECTION_TITLE[group]} · {counts[group]}
              </Eyebrow>
              <ul className={group === "sent" ? "m-0 flex list-none flex-col gap-2.5 p-0 lg:gap-0.5" : "m-0 flex list-none flex-col gap-2.5 p-0"}>{groups[group].map(rowFor)}</ul>
            </section>
          ))}
          {nextCursor && !stale && tab !== "needs" && tab !== "progress" ? (
            <div className="flex flex-col">
              {moreFailed ? <FieldError className="mb-3">Could not load more. Try again.</FieldError> : null}
              <Button variant="line" size="lg" className="w-full" disabled={loadingMore} onClick={() => void showMore()}>
                {loadingMore ? "Loading…" : "Show more"}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
