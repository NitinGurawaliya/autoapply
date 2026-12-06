"use client";

import { useSyncExternalStore } from "react";

// The large-screen layout (design/desktop.html) starts at Tailwind's `lg`, 1024 px. For parts that should not even
// mount on a phone (they fetch); anything that only looks different uses the `lg:` classes instead.
const QUERY = "(min-width: 1024px)";

function subscribe(onChange: () => void) {
  const media = window.matchMedia(QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/** True on a window 1024 px or wider; false on the server and until the page has hydrated. */
export function useDesktop() {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(QUERY).matches,
    () => false,
  );
}
