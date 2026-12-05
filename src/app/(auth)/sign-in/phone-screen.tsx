"use client";

import { useCallback, useState, type ReactNode } from "react";
import { OpeningSplash } from "@/components/patterns/opening";
import { SPLASH_COOKIE } from "./splash-cookie";

/** Y12: the frame of the number and code screens (design/sign-in-phone.html); the opening plays first, once a session. */
export function PhoneScreen({ showSplash, children }: { showSplash: boolean; children: ReactNode }) {
  const [splash, setSplash] = useState(showSplash);
  const done = useCallback(() => {
    document.cookie = `${SPLASH_COOKIE}=1; path=/; SameSite=Lax`;
    setSplash(false);
  }, []);
  return (
    <div className="mx-auto box-border flex min-h-dvh w-full max-w-120 flex-col bg-background px-6 pt-[max(24px,env(safe-area-inset-top))] pb-7 text-foreground">
      {children}
      {splash ? <OpeningSplash onDone={done} /> : null}
    </div>
  );
}
