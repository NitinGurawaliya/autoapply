import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import kvIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/kv-incremental-cache";
import doQueue from "@opennextjs/cloudflare/overrides/queue/do-queue";
import d1NextTagCache from "@opennextjs/cloudflare/overrides/tag-cache/d1-next-tag-cache";

// Where the saved pages live on Cloudflare (docs/ARCHITECTURE.md 6.30): the pages in KV (R2 needs a
// checkout on the account), one
// rebuild at a time through a Durable Object, and what revalidatePath has dropped in D1.
export default defineCloudflareConfig({
  incrementalCache: kvIncrementalCache,
  queue: doQueue,
  tagCache: d1NextTagCache,
  // A saved page is answered before the Next.js server is started, which is most of what a bot's visit would cost.
  enableCacheInterception: true,
});
