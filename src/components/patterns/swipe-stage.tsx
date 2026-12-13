"use client";

import { useImperativeHandle, useLayoutEffect, useRef, type DragEvent, type Ref } from "react";
import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "framer-motion";
import { stampClass } from "@/components/ui/marks";
import { CARD_HEIGHT, JobCard, type JobCardData } from "@/components/patterns/job-card";
import { swipe as physics, swipeHint, transition } from "@/lib/motion";

export type Direction = "left" | "right";
export type SwipeStageHandle = { fling: (direction: Direction) => void; nudge: () => void };

/** How far each card behind the top one shows below it, so the stack reads as more jobs waiting. */
const PEEK = physics.backOffsetY;

/** Over the deck: how many jobs are in the user's feed, and nothing else (owner, 1 Nov: no per-board counts). */
export function StackCount({ total, label = "in your feed" }: { total: number; label?: string }) {
  return (
    <p className="m-0 flex h-6 items-center type-meta text-muted-foreground" aria-live="polite">
      <span className="tabular-nums">{total}</span>&nbsp;{total === 1 ? "job" : "jobs"} {label}
    </p>
  );
}

/**
 * The swipe deck's look and feel (design/craft-b2.html): the top card follows the finger and tilts, Apply or Skip fades
 * in, the next card rises from behind, and the buttons grow toward the side being chosen. A release past the commit
 * distance, a button or `fling()` throws the card off screen and then calls `onCommit`; anything less springs back.
 * Two cards show their bottom edge under the top one; a tap (no drag) on the top card calls `onOpen`.
 */
export function SwipeStage({
  top,
  next,
  after,
  onCommit,
  onOpen,
  onHold,
  ref,
}: {
  top: { id: string; source?: string; card: JobCardData };
  next?: { id: string; card: JobCardData };
  /** The card under `next`: only its edge shows. */
  after?: { id: string; card: JobCardData };
  /** `id` is the card that was thrown; it may no longer be the top one when the throw ends. */
  onCommit: (direction: Direction, id: string) => void;
  onOpen?: () => void;
  /**
   * A guest's Apply (D5, design/journey.html `swipe()`): true holds the card, which springs back to the centre and is not
   * committed; the caller opens the sign-in sheet instead.
   */
  onHold?: (direction: Direction) => boolean;
  ref?: Ref<SwipeStageHandle>;
}) {
  const x = useMotionValue(0);
  const rotate = useMotionValue(0);
  const leaving = useRef(false);
  // Set once the pointer drags, so letting go after a drag is not also a tap that opens the job.
  const dragged = useRef(false);
  // Where the pointer was over the last 100 ms of a drag (raw pointer moves), and where it went down: the speed and
  // distance at release.
  const trail = useRef<Array<{ t: number; x: number }>>([]);
  const startX = useRef<number | null>(null);
  const applyOpacity = useTransform(x, [0, physics.commitAt], [0, 1]);
  const skipOpacity = useTransform(x, [-physics.commitAt, 0], [1, 0]);
  const pull = useTransform(x, (value) => Math.min(1, Math.abs(value) / physics.commitAt));
  const backScale = useTransform(pull, (p) => physics.backScale + (1 - physics.backScale) * p);
  const backY = useTransform(pull, (p) => PEEK * (1 - p));
  const afterScale = useTransform(pull, (p) => 2 * physics.backScale - 1 + (1 - physics.backScale) * p);
  const afterY = useTransform(pull, (p) => PEEK * (2 - p));
  const skipScale = useTransform(x, (value) => 1 + physics.buttonGrow * Math.max(0, Math.min(1, -value / physics.commitAt)));
  const applyScale = useTransform(x, (value) => 1 + physics.buttonGrow * Math.max(0, Math.min(1, value / physics.commitAt)));

  // Reduced motion: the card still moves, but at once.
  const reduced = useReducedMotion();
  const returnTiming = reduced ? { duration: 0 } : transition.cardReturn;
  const exitTiming = reduced ? { duration: 0 } : transition.cardExit;

  function fling(direction: Direction) {
    if (leaving.current) return;
    if (onHold?.(direction)) {
      void animate(x, 0, returnTiming);
      void animate(rotate, 0, returnTiming);
      return;
    }
    leaving.current = true;
    // The card thrown, not whichever card is on top when the throw ends (a failed save can put another one back).
    const id = top.id;
    const sign = direction === "right" ? 1 : -1;
    void animate(rotate, sign * physics.exitRotate, exitTiming);
    void animate(x, sign * physics.exitDistance, exitTiming).then(() => onCommit(direction, id));
  }

  // A new top card starts at rest (reset after it mounts, so the thrown card never flashes back to the centre). A throw
  // still running is stopped first, so it cannot carry the new card off.
  useLayoutEffect(() => {
    x.stop();
    rotate.stop();
    x.set(0);
    rotate.set(0);
    leaving.current = false;
  }, [top.id, x, rotate]);

  // The swipe hint: the top card sways towards Apply and Skip through the same values a drag moves, so its tilt, the
  // stamps and the cards behind follow as they would under a finger. A touch stops it (onPointerDown).
  function nudge() {
    if (leaving.current) return;
    const { x: xs, rotate: turns, ...timing } = swipeHint;
    void animate(x, xs, timing);
    void animate(rotate, turns, timing);
  }

  useImperativeHandle(ref, () => ({ fling, nudge }));

  return (
    <>
      <div className="relative mt-4 grid grid-cols-[minmax(0,1fr)]" style={{ paddingBottom: 2 * PEEK }}>
        {after ? (
          <motion.article
            key={after.id}
            aria-hidden="true"
            style={{ scale: afterScale, y: afterY }}
            className={`pointer-events-none relative z-0 origin-bottom [grid-area:1/1] ${CARD_HEIGHT}`}
          >
            <JobCard job={after.card} />
          </motion.article>
        ) : null}
        {next ? (
          <motion.article
            key={next.id}
            aria-hidden="true"
            style={{ scale: backScale, y: backY }}
            className={`pointer-events-none relative z-[1] origin-bottom will-change-transform [grid-area:1/1] ${CARD_HEIGHT}`}
          >
            <JobCard job={next.card} />
          </motion.article>
        ) : null}
        <motion.article
          key={top.id}
          data-job-id={top.id}
          data-source={top.source}
          drag="x"
          dragSnapToOrigin={false}
          dragMomentum={false}
          style={{ x, rotate }}
          onPointerDown={(event) => {
            dragged.current = false;
            trail.current = [{ t: event.timeStamp, x: event.clientX }];
            startX.current = event.clientX;
          }}
          // Every pointer move, not the library's once-a-frame drag callback: a quick flick is only a few moves long.
          onPointerMove={(event) => {
            if (startX.current === null) return;
            trail.current.push({ t: event.timeStamp, x: event.clientX });
            while (trail.current.length > 2 && event.timeStamp - trail.current[0].t > 100) trail.current.shift();
          }}
          onDragStart={() => {
            // A hint still swaying gives way to the finger (a plain tap lets it settle).
            x.stop();
            rotate.stop();
            dragged.current = true;
          }}
          onClick={() => {
            if (!dragged.current && !leaving.current) onOpen?.();
          }}
          // The browser's own drag of an image or a link inside the card ("See details", the logo) would cancel the
          // swipe that started on it (1 Nov: swiping did nothing when it began on those).
          onDragStartCapture={(event: DragEvent) => event.preventDefault()}
          onDrag={() => rotate.set(x.get() * physics.rotatePerPx)}
          onDragEnd={(_, info) => {
            const offset = x.get();
            // The finger's own movement over its last tenth of a second (raw pointer moves): a short flick is too few
            // moves for the library's once-a-frame estimate, which read it as standing still.
            const trailNow = trail.current;
            const first = trailNow[0];
            const last = trailNow[trailNow.length - 1];
            const moved = startX.current !== null && last ? last.x - startX.current : offset;
            const dt = first && last ? (last.t - first.t) / 1000 : 0;
            const ownVelocity = dt > 0 ? (last.x - first.x) / dt : 0;
            const velocity = Math.abs(ownVelocity) >= Math.abs(info.velocity.x) ? ownVelocity : info.velocity.x;
            trail.current = [];
            startX.current = null;
            const travel = Math.abs(moved) > Math.abs(offset) ? moved : offset;
            // Past the commit distance, or a quick flick that has started moving: a real thumb flicks fast and short.
            const flick = Math.abs(velocity) > physics.flickVelocity && Math.abs(travel) > physics.flickMin && Math.sign(velocity) === Math.sign(travel);
            if (offset > physics.commitAt || (flick && travel > 0)) fling("right");
            else if (offset < -physics.commitAt || (flick && travel < 0)) fling("left");
            else {
              void animate(x, 0, returnTiming);
              void animate(rotate, 0, returnTiming);
            }
          }}
          data-deck-top=""
          className={`relative z-[2] cursor-grab will-change-transform touch-none select-none [grid-area:1/1] active:cursor-grabbing ${CARD_HEIGHT}`}
        >
          <JobCard
            job={top.card}
            stamps={
              <>
                <motion.span aria-hidden="true" style={{ opacity: applyOpacity }} className={stampClass("apply")}>
                  Apply
                </motion.span>
                <motion.span aria-hidden="true" style={{ opacity: skipOpacity }} className={stampClass("skip")}>
                  Skip
                </motion.span>
              </>
            }
          />
        </motion.article>
      </div>
      {/* Always on screen at the bottom, clear of the home indicator: on a short phone (375x667) the stack is taller
          than the space left, and the buttons stay on screen over its bottom edge. From 1024 px up the deck sizes the
          card to fit the window, so the buttons sit under the stack and never cover the card. */}
      {/* Labelled buttons (design/craft-b2.html, Phase O4): Skip a quiet outline, Apply the one filled button; swipes and ← → still work. */}
      <div className="sticky bottom-0 z-10 mt-4 flex items-center gap-2 bg-background pt-2 pb-[max(8px,env(safe-area-inset-bottom))] lg:static lg:py-0">
        <motion.button
          type="button"
          style={{ scale: skipScale }}
          onClick={() => fling("left")}
          className="flex h-12 flex-1 cursor-pointer items-center justify-center rounded-control border border-line-strong bg-surface type-body font-semibold text-foreground outline-none active:bg-sunk focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          Skip
        </motion.button>
        <motion.button
          type="button"
          style={{ scale: applyScale }}
          onClick={() => fling("right")}
          className="flex h-12 flex-[2] cursor-pointer items-center justify-center rounded-control bg-primary type-body font-semibold text-primary-foreground outline-none active:bg-brand-press focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          Apply
        </motion.button>
      </div>
    </>
  );
}
