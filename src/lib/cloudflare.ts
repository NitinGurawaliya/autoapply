/**
 * The web app on Cloudflare Workers (docs/ARCHITECTURE.md 6.28). Two things differ from a Node server, and only these
 * helpers know about them: a connection opened in one request cannot be used by another, and the visitor's address
 * comes in Cloudflare's own header. The worker processes and `next dev` run in Node, where none of this applies.
 */
export const onWorkers = globalThis.navigator?.userAgent === "Cloudflare-Workers";

type Context = { env: Record<string, unknown> & { HYPERDRIVE?: { connectionString: string } }; ctx: object };

/** The running request's bindings. Read from where @opennextjs/cloudflare keeps it (its getCloudflareContext), so that package stays out of the worker's imports. */
export function workersContext(): Context {
  const context = (globalThis as unknown as Record<symbol, Context | undefined>)[Symbol.for("__cloudflare-context__")];
  if (!context) throw new Error("No Cloudflare request is running");
  return context;
}

/** One value per request: made on first use, dropped with the request. */
export function perRequest<T>(make: (context: Context) => T): () => T {
  const made = new WeakMap<object, { value: T }>();
  return () => {
    const context = workersContext();
    const known = made.get(context.ctx);
    if (known) return known.value;
    const value = make(context);
    made.set(context.ctx, { value });
    return value;
  };
}

/**
 * True when every visitor comes through Cloudflare: on Workers, or on our own server behind a Cloudflare Tunnel
 * (BEHIND_CLOUDFLARE=1, docs/ARCHITECTURE.md 6.31), which listens on this computer only, so nobody can go around it.
 */
export const behindCloudflare = () => onWorkers || process.env.BEHIND_CLOUDFLARE === "1";

/**
 * The visitor's address, or null. Cloudflare passes on whatever x-forwarded-for the visitor sent and adds to it, so its
 * first hop can be made up there; cf-connecting-ip is Cloudflare's own.
 */
export function clientAddress(headers: Headers): string | null {
  if (behindCloudflare()) return headers.get("cf-connecting-ip")?.trim() || null;
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
}
