"use client";

import { useState } from "react";
import { ConfirmForm, type ConfirmFormProps } from "./confirm-form";

/**
 * D5 signed out (docs/journey/TDD.md 4.5, 5): "This is you?". "That's me" goes to the guest's own feed (owner, 12 Dec:
 * the real Discover deck, not a view-only list), where the count plays and the cards follow (app/(app)/feed/guest-feed.tsx).
 */
export function GuestFlow({ formProps }: { formProps: ConfirmFormProps }) {
  const [startingOver, setStartingOver] = useState(false);

  async function startOver() {
    setStartingOver(true);
    await fetch("/api/guest", { method: "DELETE" }).catch(() => null);
    // Gone or not, the upload is where to start again; a failed delete is still swept at the end of the day.
    window.location.replace("/onboarding/resume");
  }

  return (
    <ConfirmForm
      {...formProps}
      guest={{
        startingOver,
        onStartOver: () => void startOver(),
        // A full load: the feed's shell (nav, the sign-in sheet) is the guest's, not onboarding's.
        onSaved: () => window.location.replace("/feed"),
      }}
    />
  );
}
