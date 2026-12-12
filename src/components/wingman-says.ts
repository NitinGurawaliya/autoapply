"use client";

import { useSyncExternalStore } from "react";
import type { Expression } from "@/components/brand/face";

/**
 * What Wingman is saying right now (owner, 12 Dec: the nav's app icon reacts, no separate toast). The feed publishes
 * its after-swipe words here; the nav's face takes the expression and shows the words in a bubble under the icon.
 * `null`: nothing to say, the face is idle. The publisher owns the timing (when a line comes and goes).
 */
export type Say = {
  /** A new key is a new line: the bubble comes in again. */
  key: number;
  expression: Expression;
  text: string;
  detail?: string;
  /** "needs": the lime "Needs you"; "failed": the dashed outline ("Didn't go through"). */
  tone?: "needs" | "failed";
  href?: string | null;
  action?: string | null;
};

let current: Say | null = null;
const listeners = new Set<() => void>();

function same(a: Say | null, b: Say | null) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.key === b.key && a.expression === b.expression && a.text === b.text && a.detail === b.detail && a.tone === b.tone && a.href === b.href && a.action === b.action;
}

/** Puts Wingman's line (or `null`, nothing) for the nav's face. */
export function say(next: Say | null) {
  if (same(current, next)) return;
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The line Wingman is saying now, for the nav. */
export function useWingmanSays() {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}
