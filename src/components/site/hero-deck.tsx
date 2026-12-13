"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useInView, useReducedMotion } from "framer-motion";
import { cn } from "cn";
import { CompanyMark, StatusMark } from "@/components/ui/marks";
import { PhoneLoop } from "@/components/site/media";
import { ease } from "@/lib/motion";

// The landing hero's picture (owner, 12 Dec: "the jobs around the mobile ... like they are sent and connected"): the
// phone plays the swipe, and one by one an application leaves it along a dotted flight route to a company's card, which reads
// "Filling the form" and then "Sent" with the ink check. When all six are sent the picture rests, clears and starts
// again. The companies are the journey's sample ones (Lumen Pay and friends), the same placeholder world as the clips,
// so the page never says it sent something to a real company. Under reduced motion it shows the finished state, still.

type Spot = { company: string; side: "left" | "right"; y: number };

// In the order they are sent: left, right, left... `y` is the card's centre, as a share of the picture's height.
const SPOTS: Spot[] = [
  { company: "Lumen Pay", side: "left", y: 0.17 },
  { company: "Orbit Health", side: "right", y: 0.29 },
  { company: "Kite Analytics", side: "left", y: 0.47 },
  { company: "Nimbus Labs", side: "right", y: 0.59 },
  { company: "Tessera", side: "left", y: 0.77 },
  { company: "Harbor AI", side: "right", y: 0.89 },
];
/** On a phone four cards, so the phone's screen still shows between them. */
const SMALL = 4;

// The picture's size in px at each width, the cards' and phone's widths with it, so the lines can be drawn to the
// cards' inner edges. Kept in step with the classes below (h-110 w-88 / lg:h-135 lg:w-140, cards w-38 / lg:w-44 at
// 0 / -56 px, phone w-48: on a wide screen the cards sit clear of the phone, with room for the route between).
const BOX = {
  small: { w: 352, h: 440, card: 152, out: 0, phone: 192 },
  large: { w: 560, h: 540, card: 176, out: 56, phone: 192 },
};

const STEP = 1500; // ms from one application to the next
const REST = 3; // steps the finished picture rests before it starts again

/** A soft flight arc from the phone's outer edge (a little below the card, towards Apply) up and over to the card. */
function route(b: (typeof BOX)["large"], spot: Spot) {
  const left = spot.side === "left";
  const sx = left ? b.w / 2 - b.phone / 2 - 4 : b.w / 2 + b.phone / 2 + 4;
  const ex = left ? b.card - b.out + 6 : b.w - b.card + b.out - 6;
  const ey = spot.y * b.h;
  const sy = ey + 34;
  return `M ${sx} ${sy} Q ${(sx + ex) / 2} ${ey - 30} ${ex} ${ey}`;
}

function Lines({ size, tick, still, count }: { size: keyof typeof BOX; tick: number; still: boolean; count: number }) {
  const b = BOX[size];
  const phoneH = (b.phone * 844) / 390;
  const ax = b.w / 2;
  const ay = (b.h - phoneH) / 2 + phoneH * 0.74; // about where the Apply button is on the phone's screen
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${b.w} ${b.h}`} className={cn("pointer-events-none absolute inset-0 z-3 h-full w-full overflow-visible text-primary", size === "small" ? "lg:hidden" : "hidden lg:block")}>
      {/* The flight theme's routes (design/journey.html `.routes`, `.fly`): dotted arcs from the phone's outer edge, never
          over its screen, out to each card, and a small dot flying along one as its application leaves. None on a
          phone, where the cards sit over the phone's edges and there is no room for a route. */}
      {(size === "small" ? [] : SPOTS.slice(0, count)).map((spot, index) => {
        const d = route(b, spot);
        const on = still || tick >= index;
        return (
          <g key={spot.company}>
            <motion.path
              d={d}
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeDasharray="2 9"
              strokeLinecap="round"
              initial={false}
              animate={{ opacity: on ? 0.75 : 0 }}
              transition={still ? { duration: 0 } : { duration: 0.3, ease: ease.calm }}
            />
            {!still && tick === index ? (
              <motion.circle
                r={4}
                className="fill-primary"
                style={{ offsetPath: `path("${d}")`, offsetRotate: "0deg" }}
                initial={{ offsetDistance: "0%", opacity: 1 }}
                animate={{ offsetDistance: "100%", opacity: [1, 1, 0] }}
                transition={{ duration: 1.1, delay: 0.15, ease: ease.calm, opacity: { duration: 1.3, delay: 0.15, times: [0, 0.85, 1] } }}
              />
            ) : null}
          </g>
        );
      })}
      {/* "Sent from Apply": a ring that opens on the Apply button each time an application leaves. */}
      {still || tick < 0 || tick >= count ? null : (
        <motion.circle
          key={tick}
          cx={ax}
          cy={ay}
          r={14}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          style={{ transformBox: "fill-box", transformOrigin: "center" }}
          initial={{ scale: 0.6, opacity: 0.8 }}
          animate={{ scale: 2.2, opacity: 0 }}
          transition={{ duration: 0.8, ease: ease.calm }}
        />
      )}
    </svg>
  );
}

function Card({ spot, index, phase, still }: { spot: Spot; index: number; phase: number; still: boolean }) {
  const shown = still || phase >= 0;
  const sent = still || phase >= 1;
  const from = spot.side === "left" ? 56 : -56; // it leaves the phone, towards its side
  return (
    <motion.div
      initial={false}
      animate={shown ? { opacity: 1, x: 0, scale: 1 } : { opacity: 0, x: from, scale: 0.92 }}
      transition={still ? { duration: 0 } : { duration: 0.5, ease: ease.calm, delay: shown ? 0.25 : 0 }}
      style={{ top: `${spot.y * 100}%` }}
      className={cn(
        "absolute z-4 flex w-38 -translate-y-1/2 items-center gap-2.5 rounded-panel bg-surface py-2 pr-2.5 pl-2 text-left shadow-lift lg:w-44 lg:py-2.5 lg:pr-3",
        spot.side === "left" ? "left-0 lg:-left-14" : "right-0 lg:-right-14",
        index >= SMALL && "max-lg:hidden",
      )}
    >
      <CompanyMark name={spot.company} size={36} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate type-meta leading-tight font-semibold lg:type-body lg:leading-tight">{spot.company}</span>
        <span className="relative h-5 type-meta text-muted-foreground">
          <AnimatePresence initial={false} mode="popLayout">
            {sent ? (
              <motion.span key="sent" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: ease.calm }} className="flex items-center gap-1.5 font-medium text-foreground">
                <StatusMark kind="ok" size={22} />
                Sent
              </motion.span>
            ) : (
              <motion.span key="filling" exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.2, ease: ease.calm }} className="flex items-center gap-1.5 whitespace-nowrap">
                <motion.span aria-hidden="true" animate={still ? undefined : { opacity: [1, 0.3, 1] }} transition={{ duration: 1, repeat: Infinity, ease: ease.sway }} className="size-1.5 flex-none rounded-[50%] bg-primary" />
                Filling the form
              </motion.span>
            )}
          </AnimatePresence>
        </span>
      </span>
    </motion.div>
  );
}

/** The phone playing the swipe, with applications leaving it for six companies' cards, one after another. */
export function HeroScene({ className }: { className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { amount: 0.3 });
  const still = useReducedMotion() === true;
  const [tick, setTick] = useState(-1);
  useEffect(() => {
    if (still || !inView) return;
    const timer = window.setInterval(() => setTick((t) => (t >= SPOTS.length + REST ? -1 : t + 1)), STEP);
    return () => window.clearInterval(timer);
  }, [still, inView]);
  return (
    <div
      ref={ref}
      role="img"
      aria-label="Applications leaving the phone one by one for six companies, each marked Sent"
      className={cn("relative mx-auto h-110 w-88 max-w-full lg:h-135 lg:w-140 lg:max-2xl:scale-85", className)}
    >
      <PhoneLoop name="phone-swipe" label="Swiping right on a job card" className="absolute top-1/2 left-1/2 z-2 w-48 -translate-x-1/2 -translate-y-1/2" />
      <Lines size="small" tick={tick} still={still} count={SMALL} />
      <Lines size="large" tick={tick} still={still} count={SPOTS.length} />
      {SPOTS.map((spot, index) => (
        <Card key={spot.company} spot={spot} index={index} phase={tick - index} still={still} />
      ))}
    </div>
  );
}
