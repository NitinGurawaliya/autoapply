// The streamed sign-in's relay answers the app's own addresses and no other (relay.ts; 16 Dec: users on the app's own
// domain were refused). A real relay on a local port. npx tsx scripts/relay-origins-test.ts
import { request } from "node:http";
import { relayConfig, startRelay, stopRelay } from "../src/modules/apply/sites/relay";

const failures: string[] = [];
let checks = 0;
const check = (name: string, ok: boolean) => {
  checks += 1;
  if (!ok) failures.push(name);
};
const PORT = 18787;
const base = { SOURCE_STREAM_PORT: String(PORT), SOURCE_STREAM_PUBLIC_URL: "https://relay.example", SOURCE_STREAM_SECRET: "x".repeat(40), APP_URL: "https://app.vercel.app" };

const preflight = (origin?: string) =>
  new Promise<{ status: number; allowed: string | undefined }>((resolve, reject) => {
    const req = request({ port: PORT, host: "127.0.0.1", method: "OPTIONS", path: `/stream/${"a".repeat(24)}`, headers: origin ? { origin } : {} }, (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0, allowed: res.headers["access-control-allow-origin"] });
    });
    req.on("error", reject);
    req.end();
  });

async function main() {
  const one = relayConfig(base);
  check("APP_URL alone is the one address", !("error" in one) && one.origins.join() === "https://app.vercel.app");
  check("an address that is not https is refused", "error" in relayConfig({ ...base, SOURCE_STREAM_ORIGINS: "http://own.example" }));
  check("so is one that is no address", "error" in relayConfig({ ...base, SOURCE_STREAM_ORIGINS: "own.example" }));
  await startRelay({ ...base, SOURCE_STREAM_ORIGINS: "https://own.example, https://www.own.example/" });
  for (const origin of ["https://app.vercel.app", "https://own.example", "https://www.own.example"]) {
    const got = await preflight(origin);
    check(`${origin} is answered as itself`, got.status === 204 && got.allowed === origin);
  }
  for (const origin of ["https://evil.example", "https://own.example.evil.example", "http://own.example", undefined]) check(`${origin} is refused`, (await preflight(origin)).status === 403);
  await stopRelay();
}

main()
  .catch((error) => failures.push(error instanceof Error ? error.message : "error"))
  .finally(() => {
    console.log(failures.length > 0 ? `FAIL relay-origins-test: ${failures.join("; ")}` : `PASS relay-origins-test: ${checks} checks`);
    process.exit(failures.length > 0 ? 1 : 0);
  });
