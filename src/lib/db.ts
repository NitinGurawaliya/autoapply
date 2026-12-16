import { readFileSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import pg from "pg";
import { onWorkers, perRequest } from "@/lib/cloudflare";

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

const globalForPrisma = globalThis as unknown as { prisma?: ReturnType<typeof createClient> };

export const db = onWorkers ? workersDb() : (globalForPrisma.prisma ?? createClient());

if (!onWorkers && process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = db;
}
