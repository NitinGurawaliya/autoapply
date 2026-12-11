"use client";

import { motion, useReducedMotion } from "framer-motion";
import { cn } from "cn";
import { WingmanFace, type Expression } from "@/components/brand/face";
import { Icon } from "@/components/ui/icons";
import { SourceBadge } from "@/components/ui/source-badge";
import { ease } from "@/lib/motion";

// The agent at work. Since Phase D (D7, owner 12 Dec: design/journey.html is the spec) the agent is Wingman's face:
// its eyes scan ("read") while it works and rest ("idle") when it does not. Still under reduced motion (face.module.css).

/** The agent's mark: Wingman's face, reading while it works. On an inverse surface it gets a hairline so it stays seen. */
export function AgentAvatar({
  size = 36,
  active = true,
  onInverse = false,
  expression,
  className,
}: {
  size?: number;
  active?: boolean;
  onInverse?: boolean;
  /** Overrides the default: read while active, idle otherwise. */
  expression?: Expression;
  className?: string;
}) {
  return (
    <span data-agent-avatar="" className={cn("inline-flex flex-none", className)}>
      <WingmanFace size={size} expression={expression ?? (active ? "read" : "idle")} className={onInverse ? "outline-1 outline-inverse-foreground/30" : undefined} />
    </span>
  );
}

/** Three dots that blink in turn after the agent's words while it works. */
function ThinkingDots() {
  const still = useReducedMotion();
  if (still) return <span aria-hidden="true">…</span>;
  return (
    <span aria-hidden="true" className="ml-0.5 inline-flex items-end gap-0.75 pb-0.75">
      {[0, 1, 2].map((index) => (
        <motion.span
          key={index}
          className="size-0.75 rounded-full bg-current"
          animate={{ opacity: [0.25, 1, 0.25] }}
          transition={{ duration: 1.2, ease: ease.out, repeat: Infinity, delay: index * 0.2 }}
        />
      ))}
    </span>
  );
}

/**
 * The agent and what it is doing: "Reading the application form…". `active` animates it (the work is going on);
 * finished or waiting states pass false and read as a plain line.
 */
export function AgentStatus({
  text,
  detail,
  active = true,
  size = 36,
  onInverse = false,
  expression,
  className,
}: {
  text: string;
  detail?: string;
  active?: boolean;
  size?: number;
  /** On an inverse surface (the toast): the avatar flips so it stays visible. */
  onInverse?: boolean;
  expression?: Expression;
  className?: string;
}) {
  return (
    <div role="status" aria-live="polite" data-agent-status="" className={cn("flex items-center gap-3", className)}>
      <AgentAvatar size={size} active={active} onInverse={onInverse} expression={expression} />
      <span className="flex min-w-0 flex-col gap-px">
        <span className="inline-flex items-baseline type-body font-semibold">
          <span className="truncate">{text}</span>
          {active ? <ThinkingDots /> : null}
        </span>
        {detail ? <span className="truncate type-meta opacity-75">{detail}</span> : null}
      </span>
    </div>
  );
}

export type LiveStep = { key: string; label: string; state: "done" | "now" | "todo"; /** Where the answers came from (a SourceBadge). */ source?: string; /** A plain tag instead, such as "23 fields". */ tag?: string };

/**
 * What the agent has done on the form so far, a line per step with where its answers came from (design/journey.html
 * Applying, .live): done steps with an ink check, the one in hand with a pulsing orange dot, the rest faint.
 */
export function LiveSteps({ steps, className }: { steps: LiveStep[]; className?: string }) {
  const still = useReducedMotion();
  return (
    <ol aria-label="What your agent has done" className={cn("m-0 flex list-none flex-col p-0", className)}>
      {steps.map((step) => (
        <li
          key={step.key}
          data-live={step.state}
          className={cn("grid min-h-12 grid-cols-[22px_minmax(0,1fr)_auto] items-center gap-3 border-b border-line py-2.5 transition-opacity duration-300", step.state === "todo" && "opacity-35")}
        >
          <span
            aria-hidden="true"
            className={cn(
              "flex size-5.5 items-center justify-center rounded-full border border-line-strong text-xs",
              step.state === "done" && "border-transparent bg-inverse text-inverse-foreground",
            )}
          >
            {step.state === "done" ? <Icon name="check" size={12} /> : null}
            {step.state === "now" ? (
              <motion.span
                className="size-2 rounded-full bg-primary"
                animate={still ? undefined : { opacity: [1, 0.3, 1] }}
                transition={still ? undefined : { duration: 1, repeat: Infinity, ease: ease.out }}
              />
            ) : null}
          </span>
          <span className="min-w-0 type-body">
            {step.label}
            <span className="sr-only">{step.state === "done" ? ", done" : step.state === "now" ? ", now" : ", next"}</span>
          </span>
          {step.source ? <SourceBadge source={step.source} /> : step.tag ? <span className="type-meta text-muted-foreground tabular-nums">{step.tag}</span> : <span />}
        </li>
      ))}
    </ol>
  );
}
