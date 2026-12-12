"use client";

import { createContext, useContext, useEffect, useRef, useState, type FocusEvent, type PointerEvent, type ReactNode } from "react";
import { animate, motion, useInView, useReducedMotion } from "framer-motion";
import { cn } from "cn";
import { WingmanFace, type Expression } from "@/components/brand/face";
import { ease } from "@/lib/motion";

// The landing page's motion (D3, owner 12 Dec): sections and cards rise in as they scroll into view, Wingman reacts
// when the pointer is on a start button, the numbers count up, the board logos drift past. Only transform and opacity
// move; under reduced motion everything is shown still and in place.

const RISE = { duration: 0.4, ease: ease.calm };

/** Rises 12 px and fades in the first time it scrolls into view; `index` staggers a row of cards by 60 ms. */
export function Reveal({ as = "div", index = 0, className, children }: { as?: "div" | "li"; index?: number; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const seen = useInView(ref, { once: true, amount: 0.15 });
  const still = useReducedMotion();
  const shown = seen || still === true;
  const props = {
    className,
    initial: { opacity: 0, y: 12 },
    animate: shown ? { opacity: 1, y: 0 } : { opacity: 0, y: 12 },
    transition: still ? { duration: 0 } : { ...RISE, delay: index * 0.06 },
  };
  return as === "li" ? (
    <motion.li ref={ref as React.RefObject<HTMLLIElement>} {...props}>
      {children}
    </motion.li>
  ) : (
    <motion.div ref={ref as React.RefObject<HTMLDivElement>} {...props}>
      {children}
    </motion.div>
  );
}

/** A number that counts up from 0 once it is in view, keeping what follows it ("3 min"). Rendered final on the server. */
export function CountUp({ value }: { value: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const seen = useInView(ref, { once: true, amount: 0.6 });
  const still = useReducedMotion();
  const parts = /^([\d,]+)(.*)$/.exec(value);
  const target = parts ? Number(parts[1].replace(/,/g, "")) : null;
  const rest = parts?.[2] ?? "";
  const write = (n: number) => {
    if (ref.current) ref.current.textContent = `${Math.round(n).toLocaleString("en-IN")}${rest}`;
  };
  // Set to 0 before it shows (it sits below the fold), then count when it does.
  useEffect(() => {
    if (target != null && still === false && !seen) write(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when motion is known to be allowed
  }, [still]);
  useEffect(() => {
    if (target == null || still !== false || !seen) return;
    const run = animate(0, target, { duration: 1.2, ease: ease.calm, onUpdate: write });
    return () => run.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, when it comes into view
  }, [seen, still]);
  return (
    <span ref={ref} className="tabular-nums">
      {value}
    </span>
  );
}

/** The boards in one row that drifts slowly left, forever; under reduced motion a still, wrapped row. */
export function BoardMarquee({ boards }: { boards: Array<[string, string]> }) {
  const still = useReducedMotion();
  const item = (name: string, file: string, copy: boolean) => (
    <li key={`${name}${copy ? "-2" : ""}`} aria-hidden={copy || undefined} className={cn("inline-flex flex-none items-center gap-2.25 font-semibold opacity-80", !still && "pr-7.5")}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a small static icon; next/image adds nothing here */}
      <img src={`/boards/${file}`} alt="" width={28} height={28} className="size-7 rounded-tag object-contain" />
      {name}
    </li>
  );
  if (still) {
    return <ul className="m-0 flex list-none flex-wrap justify-center gap-x-7.5 gap-y-3.5 p-0">{boards.map(([n, f]) => item(n, f, false))}</ul>;
  }
  return (
    <div className="overflow-hidden">
      <motion.ul className="m-0 flex w-max list-none p-0" animate={{ x: ["0%", "-50%"] }} transition={{ duration: 36, ease: "linear", repeat: Infinity }}>
        {boards.map(([n, f]) => item(n, f, false))}
        {boards.map(([n, f]) => item(n, f, true))}
      </motion.ul>
    </div>
  );
}

/** A slow float up and down (the journey's "drift"): 10 px over 8 s, `delay` to set floats apart. */
export function Drift({ delay = 0, className, style, children }: { delay?: number; className?: string; style?: React.CSSProperties; children: ReactNode }) {
  const still = useReducedMotion();
  return (
    <motion.div className={className} style={style} animate={still ? undefined : { y: [0, -10, 0] }} transition={{ duration: 8, ease: ease.sway, repeat: Infinity, delay }}>
      {children}
    </motion.div>
  );
}

const Mood = createContext<Expression | null>(null);

/**
 * Wingman watches the buttons inside: on "See jobs that fit me" (data-cta="wow") he is wowed, on WhatsApp
 * (data-cta="wink") he winks, by pointer or keyboard. `MoodFace` inside shows it.
 */
export function StartsMood({ className, children }: { className?: string; children: ReactNode }) {
  const [mood, setMood] = useState<Expression | null>(null);
  const read = (event: PointerEvent | FocusEvent) => {
    const cta = (event.target as Element).closest?.("[data-cta]")?.getAttribute("data-cta");
    setMood(cta === "wow" || cta === "wink" ? cta : null);
  };
  return (
    <div className={className} onPointerOver={read} onPointerLeave={() => setMood(null)} onFocus={read} onBlur={() => setMood(null)}>
      <Mood.Provider value={mood}>{children}</Mood.Provider>
    </div>
  );
}

/** The face inside a StartsMood: `rest` until a start button is pointed at. */
export function MoodFace({ size, rest = "idle" }: { size: number; rest?: Expression }) {
  const mood = useContext(Mood);
  return <WingmanFace size={size} expression={mood ?? rest} />;
}

/**
 * The public header's bar, fixed at the top with a spacer of its resting height in the page, so it can shrink without
 * moving the page. Past 24 px of scroll it sets data-scrolled, which the bar's own classes style (site-header.tsx).
 */
export function ShrinkBar({ className, children }: { className?: string; children: ReactNode }) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const read = () => setScrolled(window.scrollY > 24);
    read();
    window.addEventListener("scroll", read, { passive: true });
    return () => window.removeEventListener("scroll", read);
  }, []);
  return (
    <>
      <div aria-hidden="true" className="h-18" />
      <div className="pointer-events-none fixed inset-x-0 top-0 z-30 flex justify-center px-3 pt-3">
        <header data-scrolled={scrolled} className={cn("pointer-events-auto", className)}>
          {children}
        </header>
      </div>
    </>
  );
}
