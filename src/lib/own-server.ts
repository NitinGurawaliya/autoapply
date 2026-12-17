import { onWorkers } from "@/lib/cloudflare";

/**
 * True in the website when it runs as one long-lived Node server (docs/ARCHITECTURE.md 6.31): its memory and its open
 * database connections last between visits, so it may keep both. Not on Cloudflare or Vercel, where a process may end
 * after any response, and not in the worker.
 */
export const ownServer = !onWorkers && !process.env.VERCEL && process.env.NEXT_RUNTIME === "nodejs";
