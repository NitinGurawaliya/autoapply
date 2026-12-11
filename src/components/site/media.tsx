"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "cn";

// The landing page's moving pictures (design/landing-media.html, L2): clips made from placeholder data (Lumen Pay,
// Priya Sharma), served from public/landing. Every clip is muted, has no sound track, and plays only while it is on
// screen; a visitor who asks for less motion sees the cover picture and starts the demo with a tap.

function useOnScreen<T extends Element>(threshold: number) {
  const ref = useRef<T | null>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const watch = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold });
    watch.observe(node);
    return () => watch.disconnect();
  }, [threshold]);
  return [ref, visible] as const;
}

const lessMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A short clip that loops while it is on screen, as a phone's screen. */
export function LoopVideo({ name, label, className }: { name: string; label: string; className?: string }) {
  const [ref, visible] = useOnScreen<HTMLVideoElement>(0.25);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (visible && !lessMotion()) video.play().catch(() => undefined);
    else video.pause();
  }, [ref, visible]);
  return (
    <video
      ref={ref}
      src={`/landing/${name}.mp4`}
      poster={`/landing/${name}.jpg`}
      muted
      loop
      playsInline
      preload="none"
      aria-label={label}
      className={cn("block h-full w-full object-cover object-top", className)}
    />
  );
}

/** A phone around a clip: the hero deck's frame, at any width; `peek` shows only its top, rising out of a panel. */
export function PhoneLoop({ name, label, peek = false, className }: { name: string; label: string; peek?: boolean; className?: string }) {
  return (
    <div className={cn("relative overflow-hidden bg-background shadow-lift ring-foreground", peek ? "aspect-[390/560] rounded-t-4xl ring-7" : "aspect-[390/844] rounded-4xl ring-8", className)}>
      <LoopVideo name={name} label={label} />
    </div>
  );
}

/**
 * "Watch it apply": the demo. Browsers only start a video by itself with the sound off, so it plays muted while in
 * view, words on screen; "Sound on" starts it again from the top with its music. `name` is the file in public/landing.
 */
export function DemoVideo({ name = "demo" }: { name?: string }) {
  const [ref, visible] = useOnScreen<HTMLVideoElement>(0.5);
  const [paused, setPaused] = useState(true);
  const [muted, setMuted] = useState(true);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (visible && !held && !lessMotion()) video.play().catch(() => undefined);
    else if (!visible) video.pause();
  }, [ref, visible, held]);
  const toggle = () => {
    const video = ref.current;
    if (!video) return;
    if (video.paused) {
      setHeld(false);
      video.play().catch(() => undefined);
    } else {
      setHeld(true);
      video.pause();
    }
  };
  const sound = () => {
    const video = ref.current;
    if (!video) return;
    const on = video.muted;
    video.muted = !on;
    setMuted(!on);
    if (on) {
      // Sound on: from the top, so the music is heard from its first beat.
      video.currentTime = 0;
      setHeld(false);
      video.play().catch(() => undefined);
    }
  };
  const control = "absolute flex items-center justify-center rounded-card bg-surface text-foreground shadow-lift transition-opacity duration-120 ease-calm focus-visible:outline-2 focus-visible:outline-offset-2";
  return (
    <div className="relative mt-8 overflow-hidden rounded-card border border-line bg-sunk shadow-lift lg:mt-10">
      <video
        ref={ref}
        src={`/landing/${name}.mp4`}
        poster={`/landing/${name}.jpg`}
        muted
        loop
        playsInline
        preload="none"
        onPlay={() => setPaused(false)}
        onPause={() => setPaused(true)}
        onVolumeChange={(event) => setMuted(event.currentTarget.muted)}
        aria-label="Wingman applying to a job: it reads the boards, matches a job, opens the recruiter's own form, fills it in and presses Submit"
        className="block aspect-video w-full object-cover"
      />
      <button type="button" onClick={toggle} aria-label={paused ? "Play the demo" : "Pause the demo"} className={cn(control, paused ? "top-1/2 left-1/2 size-16 -translate-x-1/2 -translate-y-1/2 lg:size-20" : "right-3 bottom-3 size-10 opacity-80 hover:opacity-100")}>
        {paused ? (
          <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
            <path d="M8 5v14l11-7z" fill="currentColor" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <path d="M7 5h3v14H7zM14 5h3v14h-3z" fill="currentColor" />
          </svg>
        )}
      </button>
      <button type="button" onClick={sound} aria-pressed={!muted} className={cn(control, "bottom-3 left-3 h-10 gap-2 px-3.5 type-meta font-semibold")}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 9v6h4l5 4V5L8 9H4z" />
          {muted ? <path d="M17 9l4 6M21 9l-4 6" /> : <path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" />}
        </svg>
        {muted ? "Sound on" : "Sound off"}
      </button>
    </div>
  );
}
