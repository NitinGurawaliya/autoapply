"use client";

import { useEffect } from "react";

/**
 * What the error screens do with a crash (app/error.tsx, app/global-error.tsx, PageError): send it to the server log
 * (api/client-error), and when it is a page left open across a deploy asking for code files the new build no longer
 * has, reload once into the new build instead of showing an error.
 */

const RELOAD_KEY = "wingman:new-build-reload";

export function isStaleBuild(error: unknown): boolean {
  const e = error as { name?: string; message?: string } | null;
  const text = `${e?.name ?? ""} ${e?.message ?? ""}`;
  return /ChunkLoadError|Loading (CSS )?chunk [\w-]+ failed|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Failed to find Server Action/i.test(text);
}

/** Reloads the page, at most once a minute, so a page that keeps failing shows the error instead of looping. */
function reloadIntoNewBuild(): boolean {
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOAD_KEY) ?? 0) < 60_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

export function reportClientError(error: Error & { digest?: string }, boundary: string) {
  try {
    const body = JSON.stringify({
      boundary,
      name: error?.name,
      message: String(error?.message ?? "").slice(0, 500),
      digest: error?.digest,
      stack: String(error?.stack ?? "").slice(0, 2000),
      path: window.location.pathname,
    });
    const sent = navigator.sendBeacon?.("/api/client-error", new Blob([body], { type: "application/json" }));
    if (!sent) void fetch("/api/client-error", { method: "POST", body, keepalive: true, headers: { "Content-Type": "application/json" } }).catch(() => {});
  } catch {
    // Reporting never adds a second error.
  }
}

/** Reports the crash once; returns nothing. A stale page reloads itself after the report is sent. */
export function useClientError(error: (Error & { digest?: string }) | undefined, boundary: string) {
  useEffect(() => {
    if (!error) return;
    reportClientError(error, boundary);
    if (isStaleBuild(error)) reloadIntoNewBuild();
  }, [error, boundary]);
}
