"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion, useReducedMotion, type PanInfo } from "framer-motion";
import { WingmanFace } from "@/components/brand/face";
import { Receipt } from "@/components/patterns/receipt";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icons";
import { ease } from "@/lib/motion";
import type { ReceiptData } from "@/lib/receipt";
import { useApplicationsSummary, type SentNews } from "@/components/applications-summary";
import styles from "./sent-celebration.module.css";

// How long the toast stays before it slides away on its own; a finger or pointer on it holds it.
const SHOW_MS = 4500;

// A small burst around the disc, in the app's own colours (lime, the light ink on the dark card).
type Piece = { x: number; y: number; rotate: number; size: number; round: boolean; tone: string; delay: number };
function burst(count: number): Piece[] {
  return Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.6;
    const distance = 26 + Math.random() * 26;
    return {
      x: Math.cos(angle) * distance,
      y: Math.sin(angle) * distance,
      rotate: (Math.random() - 0.5) * 360,
      size: 4 + Math.round(Math.random() * 3),
      round: index % 2 === 0,
      tone: index % 3 === 0 ? "bg-inverse-foreground" : "bg-inverse-foreground/45",
      delay: 0.12 + Math.random() * 0.08,
    };
  });
}

/** The line under "Sent to X": a first, a round number, this week's count, or else the role. */
function progressLine(news: SentNews): string {
  const total = news.sentTotal;
  if (total === 1) return "Your first application is out";
  if (total && [5, 10, 25, 50, 75, 100, 150, 200, 300, 500].includes(total)) return `${total} applications sent`;
  if (news.sent.length === 1 && news.sentThisWeek && news.sentThisWeek > 1) return `${news.sent[0].title} · ${news.sentThisWeek} this week`;
  return news.sent[0]?.title ?? "";
}

function listCompanies(names: string[]) {
  const unique = [...new Set(names)];
  if (unique.length <= 2) return unique.join(" and ");
  return `${unique.slice(0, -1).join(", ")} and ${unique[unique.length - 1]}`;
}

/**
 * The "Sent!" moment (owner, 1 Nov: an application going out is the big moment, but it must never stop what the user
 * is doing). A dark toast drops in at the top, like the after-swipe toast: a lime disc pops in with an ink check, a
 * small burst and a ring flare around it, "Sent to Stripe" and a line that turns the count into progress. No scrim, no
 * focus taken, nothing under it blocked; it slides away by itself, a tap opens the application, a flick up dismisses it.
 * Under reduced motion it simply fades.
 */
export function SentToast({ news, onDone, onOpen }: { news: SentNews; onDone: () => void; onOpen: () => void }) {
  const still = useReducedMotion();
  const [pieces] = useState(() => burst(14));
  const [held, setHeld] = useState(false);
  const many = news.sent.length > 1;
  const first = news.sent[0];
  const title = many ? `${news.sent.length} applications sent` : `Sent to ${first.company}`;
  const line = many ? `To ${listCompanies(news.sent.map((item) => item.company))}` : progressLine(news);

  // A short buzz on a phone that can; nothing else moves or takes focus.
  useEffect(() => {
    // Only after the user has touched the page: before that the browser refuses and logs an error (e2e 18 Nov).
    if (still || !navigator.userActivation?.hasBeenActive) return;
    try {
      navigator.vibrate?.([18, 40, 28]);
    } catch {
      // No vibration on this device.
    }
  }, [still]);

  // Slides away on its own unless a finger or pointer rests on it.
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  }, [onDone]);
  // A flick up that dismisses it is not also a tap that opens the application.
  const flicked = useRef(false);
  useEffect(() => {
    if (held) return;
    const timer = window.setTimeout(() => done.current(), SHOW_MS);
    return () => window.clearTimeout(timer);
  }, [held]);

  // Direction B (Phase O6): the check settles in with the calm curve; no spring, no spin.
  const pop = { duration: still ? 0.2 : 0.32, ease: ease.calm };

  return (
    <motion.div
      role="status"
      aria-live="polite"
      data-sent-toast=""
      className="pointer-events-auto relative box-border flex cursor-pointer touch-pan-x items-center gap-3 rounded-panel bg-inverse px-3.5 py-3 text-inverse-foreground shadow-float select-none"
      initial={still ? { opacity: 0 } : { opacity: 0, y: -28, scale: 0.92 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={still ? { opacity: 0 } : { opacity: 0, y: -24, scale: 0.96, transition: { duration: 0.22 } }}
      transition={still ? { duration: 0.2 } : { type: "spring", stiffness: 380, damping: 26 }}
      drag={still ? false : "y"}
      dragConstraints={{ top: 0, bottom: 0 }}
      dragElastic={{ top: 0.6, bottom: 0.1 }}
      onDragStart={() => {
        flicked.current = true;
      }}
      onDragEnd={(_, info: PanInfo) => {
        if (info.offset.y < -24 || info.velocity.y < -300) onDone();
      }}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onTouchStart={() => setHeld(true)}
      onTouchEnd={() => setHeld(false)}
      onClick={() => {
        if (flicked.current) {
          flicked.current = false;
          return;
        }
        onOpen();
      }}
    >
      <div className="relative size-11 flex-none">
        {!still ? (
          <>
            <motion.span
              aria-hidden="true"
              className="absolute inset-0 rounded-full border border-inverse-foreground/60"
              initial={{ scale: 1, opacity: 0.9 }}
              animate={{ scale: 2, opacity: 0 }}
              transition={{ delay: 0.12, duration: 0.7, ease: [0.2, 0.7, 0.3, 1] }}
            />
            {pieces.map((piece, index) => (
              <motion.span
                key={index}
                aria-hidden="true"
                className={`absolute top-1/2 left-1/2 ${piece.tone} ${piece.round ? "rounded-full" : "rounded-xs"}`}
                style={{ width: piece.size, height: piece.size, marginLeft: -piece.size / 2, marginTop: -piece.size / 2 }}
                initial={{ x: 0, y: 0, opacity: 1, scale: 0.4, rotate: 0 }}
                animate={{ x: piece.x, y: piece.y, opacity: 0, scale: 1, rotate: piece.rotate }}
                transition={{ delay: piece.delay, duration: 0.75, ease: "easeOut" }}
              />
            ))}
          </>
        ) : null}
        <motion.span
          className="relative flex size-full items-center justify-center rounded-full bg-inverse-foreground text-inverse"
          initial={still ? { opacity: 0 } : { scale: 0.6, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ delay: still ? 0 : 0.06, ...pop }}
        >
          <Icon name="check" size={24} />
        </motion.span>
      </div>
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="truncate type-body font-semibold">{title}</span>
        <span className="truncate type-meta opacity-75">{line}</span>
      </span>
      <span className="flex-none type-meta font-semibold underline decoration-1 underline-offset-4">View</span>
    </motion.div>
  );
}

/** What the Sent screen shows, from GET /api/applications/[id] (its receipt and its line about the form). */
export type SentDetail = { id: string; company: string; receipt: ReceiptData; line: string };

/**
 * Sent (Phase D, D7; design/journey.html Sent, design/personality-app.html section 6): Wingman happy with one flap,
 * "Sent." in the big type, the two counts (fields filled, and the ones the user typed, from Application.fields), one dry
 * line about the form, and the receipt. Next job goes back to the feed; See what I sent opens the application.
 */
export function SentScreen({ detail, onNext, onSee, onClose }: { detail: SentDetail; onNext: () => void; onSee: () => void; onClose: () => void }) {
  const still = useReducedMotion();
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    next.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const { receipt } = detail;
  const rise = (delay: number) => (still ? { initial: { opacity: 0 }, animate: { opacity: 1 } } : { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, transition: { delay, duration: 0.4, ease: ease.calm } });

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sent-title"
      data-sent-screen=""
      className="fixed inset-0 z-70 overflow-y-auto bg-background text-foreground"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.2 } }}
    >
      <div className="mx-auto box-border flex min-h-full w-full max-w-120 flex-col px-6 pt-[max(16px,env(safe-area-inset-top))] pb-[max(24px,env(safe-area-inset-bottom))] lg:max-w-200">
        <div className="flex h-11 items-center justify-end">
          <Button type="button" variant="quiet" size="text" className="w-11" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={20} />
          </Button>
        </div>
        <div className="flex flex-1 flex-col gap-6 pt-2 lg:grid lg:grid-cols-[minmax(0,420px)_340px] lg:items-center lg:justify-center lg:gap-12">
          <div className="flex flex-col">
            <motion.span {...rise(0)} className="self-start rounded-panel shadow-lift">
              <WingmanFace expression="happy" size={64} />
            </motion.span>
            <motion.h2 {...rise(0.08)} id="sent-title" className="m-0 mt-4 type-banner">
              Sent.
            </motion.h2>
            <motion.p {...rise(0.14)} className="m-0 mt-2.5 type-body text-muted-foreground">
              {detail.company} has your application.
            </motion.p>
            <motion.div {...rise(0.2)} className="mt-5 grid grid-cols-2 gap-2.5">
              <div className="flex flex-col rounded-card bg-sunk px-3.5 py-3">
                <b className="type-score tabular-nums">{receipt.fields}</b>
                <small className="type-meta text-muted-foreground">{receipt.fields === 1 ? "field filled" : "fields filled"}</small>
              </div>
              <div className={`flex flex-col rounded-card px-3.5 py-3 ${receipt.typed === 0 ? styles.typed : "bg-sunk"}`}>
                <b className="type-score tabular-nums">{receipt.typed}</b>
                <small className={`type-meta ${receipt.typed === 0 ? "" : "text-muted-foreground"}`}>typed by you</small>
              </div>
            </motion.div>
            <motion.p {...rise(0.26)} data-form-line="" className={`m-0 mt-4 max-w-105 type-body ${styles.line}`}>
              {detail.line}
            </motion.p>
          </div>
          <Receipt receipt={receipt} className="self-center lg:self-auto" />
        </div>
        <div className="mx-auto mt-8 flex w-full max-w-120 flex-col items-center gap-1">
          <Button ref={next} type="button" variant="primary" size="xl" className="w-full" onClick={onNext}>
            Next job
          </Button>
          <Button type="button" variant="underline" size="text" className="font-normal text-muted-foreground" onClick={onSee}>
            See what I sent
          </Button>
        </div>
      </div>
    </motion.div>
  );
}

const detailSchema = (body: unknown): SentDetail | null => {
  const value = body as { id?: string; company?: string; receipt?: ReceiptData | null; line?: string | null } | null;
  if (!value?.id || !value.company || !value.receipt || !value.line) return null;
  return { id: value.id, company: value.company, receipt: value.receipt, line: value.line };
};

/** The Sent screen's data, or null when it cannot be had (then the application's own page is the fallback). */
async function loadDetail(id: string): Promise<SentDetail | null> {
  try {
    const response = await fetch(`/api/applications/${id}`, { cache: "no-store" });
    return response.ok ? detailSchema(await response.json()) : null;
  } catch {
    return null;
  }
}

/**
 * Mounted once in the signed-in shell: tells the user about applications sent since this device last showed one, on
 * any page, and the ones sent while the user was away (one toast for all of them). Each is shown once per device.
 * Watching the application's own page when it goes out, the user gets the Sent screen at once; anywhere else, the toast
 * (it never stops what they are doing), and a tap on a single one opens the Sent screen.
 */
export function SentCelebration() {
  const { sent, celebrated } = useApplicationsSummary();
  const router = useRouter();
  const pathname = usePathname();
  const [screen, setScreen] = useState<SentDetail | null>(null);
  const news = sent && sent.sent.length > 0 ? sent : null;
  const last = news ? Math.max(...news.sent.map((item) => item.submittedAt)) : 0;
  const single = news && news.sent.length === 1 ? news.sent[0].id : null;
  const watching = single !== null && pathname === `/applications/${single}`;

  const open = useCallback(
    (id: string) =>
      loadDetail(id).then((detail) => {
        if (detail) setScreen(detail);
        else router.push(`/applications/${id}`);
      }),
    [router],
  );

  // The user is on this application's page as it goes out: the Sent screen, not a toast. Not cancelled when the news
  // clears (celebrated() clears it at once); the screen still opens.
  useEffect(() => {
    if (!watching || !single) return;
    celebrated(last);
    loadDetail(single).then((detail) => {
      if (detail) setScreen(detail);
    });
  }, [watching, single, last, celebrated]);

  const close = useCallback(() => setScreen(null), []);

  return (
    <>
      <div className="pointer-events-none fixed inset-x-0 top-[calc(max(12px,env(safe-area-inset-top))+52px)] z-50 mx-auto box-border w-full max-w-120 px-4">
        <AnimatePresence>
          {news && !watching ? (
            <SentToast
              key={last}
              news={news}
              onDone={() => celebrated(last)}
              onOpen={() => {
                celebrated(last);
                if (single) void open(single);
                else router.push("/applications");
              }}
            />
          ) : null}
        </AnimatePresence>
      </div>
      <AnimatePresence>
        {screen ? (
          <SentScreen
            key={screen.id}
            detail={screen}
            onClose={close}
            onNext={() => {
              setScreen(null);
              router.push("/feed");
            }}
            onSee={() => {
              setScreen(null);
              if (pathname === `/applications/${screen.id}`) router.refresh();
              else router.push(`/applications/${screen.id}`);
            }}
          />
        ) : null}
      </AnimatePresence>
    </>
  );
}
