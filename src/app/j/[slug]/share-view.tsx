"use client";

import { useEffect, useRef } from "react";

/**
 * Counts a view of a job page (the share funnel, U7) from the browser, not while the page is built: the page is a saved
 * copy for most visitors, and a bot that only fetches it wrote a row for every page (16 Dec: 93,000 in 4 days). Where
 * the person came from is the shared link's ?s=, or the #co or #sr of a link on our own company and search pages (after
 * the #, so it is one address per job to a crawler).
 */
export function ShareView({ jobId }: { jobId: string }) {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    const source = new URLSearchParams(window.location.search).get("s") ?? window.location.hash.slice(1);
    void fetch("/api/share/view", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jobId, source }), keepalive: true }).catch(() => undefined);
  }, [jobId]);
  return null;
}
