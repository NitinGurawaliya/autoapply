"use client";

import { useEffect, useState } from "react";
import { cn } from "cn";
import { Logo } from "@/components/brand/logo";
import { FaceLogo } from "@/components/brand/face";
import { Button } from "@/components/ui/button";

/** The logo at the top of sign-in, the share page, the phone form and the desktop bar: Wingman's face and its name (D2). */
export function LogoMark() {
  return <FaceLogo size={28} />;
}

const part = "transition-[translate,opacity] duration-500 ease-calm";
const shown = "translate-y-0 opacity-100";
const hidden = "translate-y-2 opacity-0";

/**
 * The opening animation: the left wing lands, the right wing lifts in, then the rest of the word. Short ease-outs only
 * (Direction B: no bounce). Calls `onDone` when it has played, or when Continue is tapped.
 */
export function OpeningSplash({ onDone }: { onDone: () => void }) {
  const [phase, setPhase] = useState(0);

  useEffect(() => {
    const timers = [
      window.setTimeout(() => setPhase(1), 200),
      window.setTimeout(() => setPhase(2), 700),
      window.setTimeout(() => setPhase(3), 1150),
      window.setTimeout(onDone, 2400),
    ];
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [onDone]);

  return (
    <div className="fixed inset-0 z-50 mx-auto flex max-w-120 flex-col bg-splash text-foreground">
      <div className="flex flex-1 flex-col items-center justify-center gap-5 pb-10">
        <Logo
          height={64}
          className="block"
          parts={{
            left: cn(part, phase >= 1 ? shown : hidden),
            right: cn(part, phase >= 2 ? shown : "translate-y-4 opacity-0"),
            word: cn(part, phase >= 3 ? shown : hidden),
          }}
        />
        <span className={cn("type-body text-muted-foreground", part, phase >= 3 ? shown : hidden)}>Swipe right. We apply.</span>
      </div>
      <div className="flex justify-center pb-10">
        <Button variant="underline" size="text" onClick={onDone}>
          Continue
        </Button>
      </div>
    </div>
  );
}
