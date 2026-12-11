"use client";

import { useEffect } from "react";
import { cn } from "cn";
import { LOGO } from "@/components/brand/logo";
import styles from "./face.module.css";

/**
 * Wingman's expressions (Phase D, D2). Each is a small change to the eyes:
 * idle (blinks), read (eyes scan), wow (85+ match), wink (80 to 84), happy (sent: arcs and one flap),
 * side (a long form, a skip), think (needs you), sad (didn't go through), sleepy (done for today).
 */
export type Expression = "idle" | "read" | "wow" | "wink" | "happy" | "side" | "think" | "sad" | "sleepy";

let following = false;

/** One listener for the whole page: the eyes follow the pointer, and glance around on a touch screen. */
function followPointer() {
  if (following || typeof window === "undefined") return;
  following = true;
  const root = document.documentElement.style;
  let last = 0;
  const set = (x: number, y: number) => {
    root.setProperty("--wm-px", `${x.toFixed(1)}px`);
    root.setProperty("--wm-py", `${y.toFixed(1)}px`);
  };
  window.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerType !== "mouse") return;
      last = Date.now();
      set((e.clientX / window.innerWidth - 0.5) * 9, (e.clientY / window.innerHeight - 0.5) * 7);
    },
    { passive: true },
  );
  window.setInterval(() => {
    if (Date.now() - last < 5000 || document.hidden) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    set(Math.random() * 8 - 4, Math.random() * 5 - 2.5);
  }, 2600);
}

function Eye({ cx }: { cx: number }) {
  return (
    <g className={styles.e}>
      <circle className={styles.ew} cx={cx} cy={24} r={12} />
      <circle className={styles.pp} cx={cx} cy={25} r={6} />
      <rect className={styles.lid} x={cx - 14} y={10} width={28} height={28} />
      <path className={styles.arc} d={`M${cx - 10} 28 q10 -13 20 0`} />
    </g>
  );
}

/**
 * Wingman's face: the W on an ink tile with two eyes. `size` in px (28 top bar, 32 beside a line, 56 Sent, 64 sticker,
 * 76 hello). Decorative by default; pass `label` when the face is the only thing saying who speaks.
 */
export function WingmanFace({
  expression = "idle",
  size = 32,
  label,
  className,
}: {
  expression?: Expression;
  size?: number;
  label?: string;
  className?: string;
}) {
  useEffect(followPointer, []);
  return (
    <span
      className={cn(styles.tile, className)}
      data-x={expression}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.3) }}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <svg viewBox="0 0 100 100" className={styles.svg}>
        <g>
          <Eye cx={31} />
        </g>
        <g className={styles.eR}>
          <Eye cx={69} />
        </g>
        <path className={styles.brow} d="M19 11 L41 6 M81 11 L59 6" />
        <text className={styles.zz} x={86} y={8}>
          z
        </text>
        <g transform="translate(19 45) scale(.62)" fill="none" strokeWidth={21} strokeLinecap="round" strokeLinejoin="round">
          <path className={styles.wl} d={LOGO.left} />
          <path className={styles.wr} d={LOGO.right} />
        </g>
      </svg>
    </span>
  );
}

/** The brand in a top bar: the face and the word Wingman. */
export function FaceLogo({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <span className={cn(styles.brand, className)} style={{ fontSize: Math.round(size * 0.64) }} aria-label="Wingman" role="img">
      <WingmanFace size={size} />
      <span aria-hidden="true">Wingman</span>
    </span>
  );
}
