// L1 (docs/linkedin/TASKS.md#l1): a user's real LinkedIn connect, on this computer's screen, before LinkedIn is offered
// in the app (ENABLE_LINKEDIN is off, so there is no Account card for it yet).
//
// node --env-file=<the screen worker's env file> node_modules/tsx/dist/cli.mjs scripts/linkedin-connect.ts --email you@example.com
//   Needs DATABASE_URL, BROWSER_STATE_KEY and a proxy (LINKEDIN_PROXY_URL, else SIGNED_IN_PROXY_URL); nothing is printed from them.
//   Marks the user's LinkedIn connection "connecting" (the owner's go in chat is the consent) WITHOUT queueing it, so no
//   worker picks it up, then runs the connect here: LinkedIn's own login opens in a Chrome window on this screen, through
//   the user's own proxy, light (no pictures). The PERSON signs in there, on LinkedIn's own page (their password, Google
//   or a passkey, and any check LinkedIn shows); the script types nothing and reads no form. The session is sealed once
//   LinkedIn's own account call answers signed in. Prints the outcome and the connection's status, nothing else.
import { db } from "../src/lib/db";
import { runConnect } from "../src/modules/apply/sites/connect";
import { getConnection, startConnect } from "../src/modules/sources";

function arg(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : undefined;
}

(async () => {
  const email = arg("email");
  if (!email) throw new Error("usage: --email <the user's email>");
  const user = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) throw new Error("no such user");
  // Not queued: this process runs the connect itself.
  const started = await startConnect(user.id, "linkedin", async () => "here");
  if (!started.ok) throw new Error(`the connect did not start: ${started.reason}`);
  console.log("A Chrome window opens on this screen: sign in to LinkedIn there yourself (10 minutes).");
  const outcome = await runConnect(user.id, "linkedin", { firstRun: false });
  const connection = await getConnection(user.id, "linkedin");
  console.log(`outcome: ${outcome}; connection: ${connection?.status ?? "none"}${connection?.accountLabel ? " (named)" : ""}${connection?.lastError ? `; ${connection.lastError}` : ""}`);
  await db.$disconnect();
  process.exit(outcome === "connected" ? 0 : 1);
})().catch((error) => {
  console.error(`FAIL linkedin-connect: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
