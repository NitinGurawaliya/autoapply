import type { ReactNode } from "react";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { CompanyMark, StatusMark } from "@/components/ui/marks";
import { AgentStatus } from "@/components/patterns/agent-status";

// The four kinds of row on the applications list (design/applications.html). Each row is an <li> with a link to the
// application; actions (cancel, retry) sit outside the link so they stay separate buttons.

/** Waiting for the user: raised card with what they asked and a lime button. */
export function NeedsRow({
  href,
  current,
  company,
  logoUrl,
  role,
  when,
  ask,
  cta,
  actions,
}: {
  href: string;
  /** The application open beside the list (large screens): outlined. */
  current?: boolean;
  company: string;
  logoUrl?: string | null;
  role: string;
  when: string;
  ask: string;
  cta: string;
  actions?: ReactNode;
}) {
  return (
    <li data-row="needs" data-current={current ? "" : undefined} className="box-border flex flex-col gap-3 rounded-panel bg-surface p-4 shadow-lift data-current:outline data-current:outline-1 data-current:outline-foreground">
      <Link href={href} prefetch={false} className="flex flex-col gap-3 text-foreground no-underline">
        <div className="flex items-center gap-3">
          <CompanyMark name={company} logoUrl={logoUrl} size={44} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="type-body font-semibold">{role}</span>
            <span className="type-meta text-muted-foreground">
              {company} · paused {when}
            </span>
          </div>
        </div>
        <p className="m-0 type-body leading-[1.4]">{ask}</p>
      </Link>
      <Link href={href} prefetch={false} className={buttonVariants({ variant: "primary", size: "row", className: "w-full shadow-none" })}>
        {cta}
      </Link>
      {actions ? <div className="-mt-1 flex justify-center">{actions}</div> : null}
    </li>
  );
}

/** The agent is working on it: the agent's mark, breathing, and what it is doing in its own words. */
export function ProgressRow({
  href,
  current,
  company,
  logoUrl,
  role,
  stage,
  label,
  actions,
}: {
  href: string;
  /** The application open beside the list (large screens): outlined. */
  current?: boolean;
  company: string;
  logoUrl?: string | null;
  role: string;
  stage: number;
  label: string;
  actions?: ReactNode;
}) {
  return (
    <li data-row="progress" data-current={current ? "" : undefined} className="box-border flex flex-col gap-2 rounded-card border border-line bg-surface p-3.5 lg:border-transparent lg:bg-transparent lg:hover:bg-surface lg:data-current:bg-surface data-current:outline data-current:outline-1 data-current:outline-foreground">
      <Link href={href} prefetch={false} className="flex flex-col gap-3 text-foreground no-underline">
        <div className="flex items-center gap-3">
          <CompanyMark name={company} logoUrl={logoUrl} size={40} tone="subtle" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="type-body font-semibold">{role}</span>
            <span className="type-meta text-muted-foreground">{company}</span>
          </div>
        </div>
      </Link>
      <div className="flex min-h-9 items-center justify-between gap-3">
        <AgentStatus text={label} size={28} active={stage < 3} className="min-w-0 [&_span]:type-meta" />
        {actions ? <span className="-my-2 flex-none">{actions}</span> : null}
      </div>
    </li>
  );
}

/** Sent: a quiet row with an ink check. */
export function SentRow({ href, current, company, logoUrl, role, when }: { href: string; current?: boolean; company: string; logoUrl?: string | null; role: string; when: string }) {
  return (
    <li data-row="sent" data-current={current ? "" : undefined} className="rounded-card data-current:outline data-current:outline-1 data-current:outline-foreground">
      <Link
        href={href}
        prefetch={false}
        // From 1024 px up (design/desktop.html) a sent row is flat: no box until it is hovered or open beside the list.
        className="box-border flex min-h-16 items-center gap-3 rounded-card border border-line bg-surface py-2.5 pr-3 pl-3.5 text-foreground no-underline lg:border-transparent lg:bg-transparent lg:hover:bg-surface lg:in-data-current:bg-surface"
      >
        <CompanyMark name={company} logoUrl={logoUrl} size={40} tone="subtle" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="type-body font-semibold">{role}</span>
          <span className="type-meta text-muted-foreground">
            {company} · {when}
          </span>
        </div>
        <StatusMark kind="ok" />
        <span className="sr-only">Sent</span>
      </Link>
    </li>
  );
}

/** Didn't go through: dashed, with the dashed status, the reason and what to do (Retry, or nothing). */
export function FailedRow({
  href,
  current,
  company,
  logoUrl,
  role,
  reason,
  action,
}: {
  href: string;
  /** The application open beside the list (large screens): outlined. */
  current?: boolean;
  company: string;
  logoUrl?: string | null;
  role: string;
  reason: string;
  action?: ReactNode;
}) {
  return (
    <li
      data-row="failed"
      data-current={current ? "" : undefined}
      className="box-border flex min-h-16 items-center gap-3 rounded-card border border-dashed border-dash py-3 pr-3 pl-3.5 data-current:outline data-current:outline-1 data-current:outline-foreground"
    >
      <Link href={href} prefetch={false} className="flex min-w-0 flex-1 items-center gap-3 text-foreground no-underline">
        <CompanyMark name={company} logoUrl={logoUrl} size={40} tone="outline" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.75">
          <span className="type-body font-semibold">
            {role} · {company}
          </span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 type-meta text-muted-foreground">
            {/* Dashed, as every "didn't go through" is (design/journey.html .st.fail, Phase D8). */}
            <span data-status="failed" className="inline-flex h-6 flex-none items-center rounded-tag border border-dashed border-dash px-2 font-medium">
              Didn&apos;t go through
            </span>
            <span className="min-w-0">{reason}</span>
          </span>
        </div>
      </Link>
      <span className="flex-none">{action ?? <span className="type-meta font-semibold text-muted-foreground">Nothing to do</span>}</span>
    </li>
  );
}
