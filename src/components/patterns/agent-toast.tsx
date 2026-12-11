import Link from "next/link";
import { cn } from "cn";
import { AccentPill } from "@/components/ui/chip";
import { WingmanFace, type Expression } from "@/components/brand/face";
import { AgentAvatar, AgentStatus } from "@/components/patterns/agent-status";
import { explainOutcome } from "@/lib/explain";
import { STAGES, statusMeta } from "@/lib/status-meta";

/** Wingman's reaction to a swipe (D6, design/personality-app.html section 4): to an Apply by its score, or to a Skip. */
export type Reaction = { kind: "apply"; score: number } | { kind: "skip" };

/** Wide eyes at 85 and up, a wink at 80 to 84, happy below; the side-eye on a Skip. */
export function reactionFace(reaction: Reaction): Expression {
  if (reaction.kind === "skip") return "side";
  return reaction.score >= 85 ? "wow" : reaction.score >= 80 ? "wink" : "happy";
}

/** The line that goes with the face (design/journey.html, react()). */
export function reactionLine(reaction: Reaction, company: string) {
  if (reaction.kind === "skip") return "Skipped. I'll show fewer like this.";
  const { score } = reaction;
  const words = score >= 80 ? "Good pick. On it." : score >= 75 ? "A solid fit. On it." : "A stretch, but I'll make the case.";
  return `${company}, ${score}. ${words}`;
}

/** The face and its line: the toast's first moment after a swipe, before the agent's own words take over. */
function ReactionBody({ reaction, company, detail }: { reaction: Reaction; company: string; detail?: string }) {
  return (
    <div role="status" aria-live="polite" className="flex min-w-0 flex-1 items-center gap-3" data-reaction={reactionFace(reaction)}>
      {/* On the toast the face is flipped, a paper tile with ink eyes (design/journey.html .toast .face), so it shows on ink. */}
      <WingmanFace expression={reactionFace(reaction)} size={32} className="[--face-eye:var(--inverse)] [--face-ring:none] [--face:var(--inverse-foreground)]" />
      <span className="flex min-w-0 flex-col gap-px">
        <span className="truncate type-body font-medium">{reactionLine(reaction, company)}</span>
        {detail ? <span className="truncate type-meta opacity-75">{detail}</span> : null}
      </span>
    </div>
  );
}

/**
 * The dark card that drops in after a right swipe: the agent at work on that application, in its own words, until the
 * outcome. In progress: "Applying to X" and the stage (`stage` 0 getting ready to 3 sent). Sent: "Sent to X". Needs you:
 * the lime "Needs you" and "Answer". Didn't go through (blocked, failed, cancelled): a dashed outline and why.
 * `href` is null until the swipe is saved (no application yet); the caller decides when it shows and hides.
 * `reaction` (D6): while set, an application still in progress shows Wingman's face and line for the swipe instead; a
 * Skip's reaction is the whole card, with nothing to open.
 */
export function AgentToast({
  company,
  stage,
  status = "queued",
  error = null,
  detail,
  href,
  visible,
  reaction = null,
  className,
}: {
  company: string;
  stage: number;
  status?: string;
  error?: string | null;
  /** Overrides the outcome's words (a swipe that could not be saved has no application to explain). */
  detail?: string;
  href: string | null;
  visible: boolean;
  reaction?: Reaction | null;
  className?: string;
}) {
  const group = statusMeta(status).group;
  const at = Math.max(0, Math.min(3, stage));
  const outcome = explainOutcome(status, error);

  let body;
  let action: string | null = "View";
  if (group === "sent") {
    body = <AgentStatus className="min-w-0 flex-1" text={`Sent to ${company}`} detail="Your agent submitted it" active={false} onInverse />;
  } else if (group === "failed") {
    body = <AgentStatus className="min-w-0 flex-1" text="Didn't go through" detail={`${detail ?? outcome.headline} · ${company}`} active={false} onInverse />;
  } else if (group === "needs") {
    action = "Answer";
    // The "Needs you" label sits beside the company, so the question's line keeps the width; flipped on the toast.
    body = (
      <div role="status" aria-live="polite" className="flex min-w-0 flex-1 items-center gap-3">
        <AgentAvatar active={false} onInverse />
        <span className="flex min-w-0 flex-col gap-px">
          <span className="flex min-w-0 items-center gap-2 type-body font-semibold">
            <span className="truncate">{company}</span>
            <AccentPill className="h-6 flex-none bg-inverse-foreground px-2 text-xs text-inverse">Needs you</AccentPill>
          </span>
          <span className="truncate type-meta opacity-75">{detail ?? outcome.headline}</span>
        </span>
      </div>
    );
  } else if (reaction) {
    body = <ReactionBody reaction={reaction} company={company} detail={reaction.kind === "apply" ? STAGES[at] : undefined} />;
    if (reaction.kind === "skip") action = null;
  } else {
    body = <AgentStatus className="min-w-0 flex-1" text={`Applying to ${company}`} detail={STAGES[at]} active onInverse />;
  }

  const classes = cn(
    "box-border flex items-center gap-3 rounded-panel border bg-inverse px-3.5 py-3 text-inverse-foreground no-underline shadow-float transition-[transform,opacity] duration-380 ease-calm",
    group === "failed" ? "border-dashed border-dash" : "border-transparent",
    visible ? "pointer-events-auto translate-y-0 scale-100 opacity-100" : "pointer-events-none -translate-y-4.5 scale-[0.97] opacity-0",
    className,
  );

  if (!href || reaction?.kind === "skip") {
    // The swipe is still being saved: nothing to open yet.
    return (
      <div aria-hidden={!visible} data-agent-toast="" data-status={status} className={classes}>
        {body}
      </div>
    );
  }
  return (
    <Link href={href} aria-hidden={!visible} tabIndex={visible ? undefined : -1} data-agent-toast="" data-status={status} className={classes}>
      {body}
      {action ? <span className="flex-none type-meta font-semibold underline decoration-1 underline-offset-4">{action}</span> : null}
    </Link>
  );
}
