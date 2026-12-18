import { readFileSync } from "node:fs";

/**
 * Checks that an env file holds every setting its part needs, by name only (values are never printed). Run by
 * scripts/deploy.ps1 before anything is stopped, so a setting left behind in a move (17 Dec: PRO_PLAN and the Dodo keys
 * stayed in Vercel and Pro silently vanished) stops the deploy instead.
 *   npx tsx scripts/env-check.ts <env file> web|worker      prints OK, or MISSING <names> and exits 1
 */

const ALWAYS = {
  web: ["DATABASE_URL", "DIRECT_URL", "AUTH_SECRET", "AUTH_GOOGLE_ID", "AUTH_GOOGLE_SECRET", "APP_URL", "ACCOUNTS_KEY", "BROWSER_STATE_KEY", "PHONE_CODE_SECRET", "SOURCE_STREAM_SECRET", "LLM_PROVIDER"],
  worker: ["DATABASE_URL", "DIRECT_URL", "APP_URL", "ACCOUNTS_KEY", "LLM_PROVIDER"],
} as const;

/** Settings needed only when a switch is on: [switch, part it applies to, names]. */
const WHEN: Array<[string, "web" | "worker" | "both", string[]]> = [
  ["PRO_PLAN", "both", ["DODO_PAYMENTS_API_KEY", "DODO_PAYMENTS_ENVIRONMENT", "DODO_PRO_PRODUCT_ID", "NEXT_PUBLIC_PRO_PRICE_INR"]],
  ["PRO_PLAN", "web", ["DODO_PAYMENTS_WEBHOOK_KEY"]],
  ["WHATSAPP_ENABLED", "both", ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_NUMBER_E164"]],
  ["WHATSAPP_ENABLED", "web", ["WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"]],
  // LinkedIn's applies (docs/linkedin/TDD.md) open the user's sealed session through the user's proxy: its own
  // (LINKEDIN_PROXY_URL) or the signed-in sites' one.
  ["ENABLE_LINKEDIN_APPLY", "worker", ["ENABLE_LINKEDIN", "BROWSER_STATE_KEY", "LINKEDIN_PROXY_URL|SIGNED_IN_PROXY_URL"]],
];

/** The LLM provider's own key. */
const PROVIDER_KEY: Record<string, string[]> = { openai: ["OPENAI_API_KEY"], gemini: ["GEMINI_API_KEY"], vertex: ["VERTEX_SA_KEY|VERTEX_SA_FILE"] };

function read(file: string): Map<string, string> {
  const env = new Map<string, string>();
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m) env.set(m[1], m[2].replace(/^["']|["']$/g, "").trim());
  }
  return env;
}

function main() {
  const [file, part] = process.argv.slice(2) as [string, "web" | "worker"];
  if (!file || (part !== "web" && part !== "worker")) {
    console.log("usage: npx tsx scripts/env-check.ts <env file> web|worker");
    process.exit(2);
  }
  const env = read(file);
  const on = (name: string) => !["", "0", "false", "off"].includes((env.get(name) ?? "").toLowerCase());
  const need: string[] = [...ALWAYS[part]];
  for (const [sw, where, names] of WHEN) if ((where === "both" || where === part) && on(sw)) need.push(...names);
  need.push(...(PROVIDER_KEY[(env.get("LLM_PROVIDER") ?? "openai").toLowerCase()] ?? []));
  const missing = need.filter((n) => !n.split("|").some((alt) => on(alt)));
  console.log(missing.length ? `MISSING ${missing.join(" ")}` : `OK ${part} (${need.length} settings)`);
  process.exit(missing.length ? 1 : 0);
}

main();
