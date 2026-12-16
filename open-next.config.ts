import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";
import { withRegionalCache } from "@opennextjs/cloudflare/overrides/incremental-cache/regional-cache";
import doQueue from "@opennextjs/cloudflare/overrides/queue/do-queue";
import d1NextTagCache from "@opennextjs/cloudflare/overrides/tag-cache/d1-next-tag-cache";

// Where the saved pages live on Cloudflare (docs/ARCHITECTURE.md 6.28): the pages in R2 with a copy near the visitor, one
// rebuild at a time through a Durable Object, and what revalidatePath has dropped in D1.
export default defineCloudflareConfig({
  incrementalCache: withRegionalCache(r2IncrementalCache, { mode: "long-lived" }),
  queue: doQueue,
  tagCache: d1NextTagCache,
  // A saved page is answered before the Next.js server is started, which is most of what a bot's visit would cost.
  enableCacheInterception: true,
});
