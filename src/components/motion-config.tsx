"use client";

import { MotionConfig } from "framer-motion";

/** Framer Motion follows the phone's "reduce motion" setting: transforms are skipped, fades stay. */
export function ReducedMotion({ children }: { children: React.ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
}
