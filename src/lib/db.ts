import { readFileSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@prisma/client";
import pg from "pg";
import { onWorkers, perRequest } from "@/lib/cloudflare";
import { ownServer } from "@/lib/own-server";

export function loadEnvFile() {
  let text = "";
  try {
    text = readFileSync(".env", "utf8");
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!key || process.env[key]) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

loadEnvFile();

// Job.terms (every word of a job, for the feed's skill lookup in modules/jobs/match.ts) is a few KB per job and only
// read in raw SQL, so no Prisma query returns it unless it asks.
const createClient = (adapter?: PrismaPg) => new PrismaClient({ omit: { job: { terms: true } }, ...(adapter ? { adapter } : {}) });

// On Cloudflare (lib/cloudflare.ts) each request gets its own client, over Hyperdrive, which keeps the real connections to
// Neon open. `db` stays one import for everyone: there it hands every call to the running request's client. Four
// connections at most, because a request there may hold six open at once and model calls need some.
export const requestPool = perRequest(({ env }) => new pg.Pool({ connectionString: env.HYPERDRIVE?.connectionString ?? process.env.DATABASE_URL, max: 4 }));
const requestClient = perRequest(() => createClient(new PrismaPg(requestPool())));
const workersDb = () =>
  new Proxy({} as ReturnType<typeof createClient>, {
    get(_, name) {
      const client = requestClient();
      const value = Reflect.get(client, name, client);
      return typeof value === "function" ? value.bind(client) : value;
    },
  });

const globalForPrisma = globalThis as unknown as { prisma?: ReturnType<typeof createClient>; wingmanPool?: pg.Pool };

// On our own server (lib/own-server.ts) the website asks through node-postgres: one round trip per query, where Prisma's
// own engine makes two or three through Neon's pooler, and each is ~250 ms from India. Connections are kept open, and a
// few are opened ahead, because opening one takes four trips. The worker keeps Prisma's engine.
function openPool() {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 12, min: 4, idleTimeoutMillis: 5 * 60_000, connectionTimeoutMillis: 20_000, keepAlive: true, keepAliveInitialDelayMillis: 10_000 });
  // An idle connection the other side closed: the pool drops it and opens another when one is needed.
  pool.on("error", (error) => console.error(`database connection lost: ${error.message}`));
  if (process.env.NEXT_PHASE !== "phase-production-build") for (let i = 0; i < 4; i += 1) void pool.connect().then((client) => client.release(), () => undefined);
  return pool;
}
// On globalThis: Next.js bundles pages and route handlers separately, and each would open its own.
const serverPool = ownServer ? (globalForPrisma.wingmanPool ??= openPool()) : null;

export const db = onWorkers ? workersDb() : (globalForPrisma.prisma ?? createClient(serverPool ? new PrismaPg(serverPool) : undefined));

if (!onWorkers && (serverPool || process.env.NODE_ENV !== "production")) {
  globalForPrisma.prisma = db;
}

/** One read that the database stops after `ms`. On our own server in two round trips instead of four. */
export async function readWithin<T>(ms: number, sql: Prisma.Sql): Promise<T[]> {
  const limit = String(Math.floor(ms));
  if (!serverPool) {
    const [, rows] = await db.$transaction([db.$executeRaw`SELECT set_config('statement_timeout', ${limit}, true)`, db.$queryRaw<T[]>(sql)]);
    return rows;
  }
  const client = await serverPool.connect();
  try {
    await client.query(`BEGIN READ ONLY; SET LOCAL statement_timeout = ${limit}`);
    return (await client.query(sql.text, sql.values as unknown[])).rows as T[];
  } finally {
    void client.query("ROLLBACK").then(() => client.release(), (error: Error) => client.release(error));
  }
}
