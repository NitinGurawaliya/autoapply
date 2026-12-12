"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { SignInSheet } from "@/components/patterns/sign-in-sheet";
import { clearGuestPending, rememberGuestPending, type GuestPending } from "@/components/guest-pending";

type GuestSheet = {
  /** Opens the sign-in sheet; with a job, that job is pending ("Then X's application goes out"). */
  open: (pending?: GuestPending | null) => void;
  /** "Your resume and your N matches come with you": the feed tells the sheet its count. */
  setMatches: (count: number) => void;
};

const GuestSheetContext = createContext<GuestSheet | null>(null);

/**
 * D5 guest feed (docs/journey/TDD.md 4.6, 5): one sign-in sheet for the whole guest shell. The deck's first Apply opens
 * it with that job pending; the nav's Sign in and the Applications empty state open it without one. Closing it drops
 * the pending job (the card is still in the deck).
 */
export function GuestSheetProvider({ children, googleSignIn }: { children: ReactNode; googleSignIn: (() => Promise<void>) | null }) {
  const [isOpen, setOpen] = useState(false);
  const [pending, setPending] = useState<GuestPending | null>(null);
  const [matches, setMatches] = useState(0);

  const open = useCallback((job?: GuestPending | null) => {
    if (job) rememberGuestPending(job);
    else clearGuestPending();
    setPending(job ?? null);
    setOpen(true);
  }, []);
  const value = useMemo(() => ({ open, setMatches }), [open]);

  return (
    <GuestSheetContext.Provider value={value}>
      {children}
      <SignInSheet
        open={isOpen}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            clearGuestPending();
            setPending(null);
          }
        }}
        matches={matches}
        pending={pending}
        googleSignIn={googleSignIn}
      />
    </GuestSheetContext.Provider>
  );
}

export function useGuestSheet() {
  return useContext(GuestSheetContext);
}

/** The nav's profile slot for a guest (design/journey.html): Sign in, which opens the same sheet. */
export function GuestSignInButton() {
  const sheet = useGuestSheet();
  return (
    <Button type="button" variant="line" size="md" className="rounded-full" onClick={() => sheet?.open(null)}>
      Sign in
    </Button>
  );
}

/** Applications for a guest: nothing sent yet, and the way to start. */
export function GuestSheetButton({ children }: { children: ReactNode }) {
  const sheet = useGuestSheet();
  return (
    <Button type="button" variant="primary" size="xl" className="w-full" onClick={() => sheet?.open(null)}>
      {children}
    </Button>
  );
}
