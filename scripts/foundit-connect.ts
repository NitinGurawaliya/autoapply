// F4 (docs/foundit/TASKS.md#f4): the owner's real Foundit connect, on this computer's screen, before Foundit is offered in
// the app (ENABLE_FOUNDIT is off, so there is no Account card and no stream page for it yet).
//
// node --env-file=<the screen worker's env file> node_modules/tsx/dist/cli.mjs scripts/foundit-connect.ts --email you@example.com
//   Needs DATABASE_URL, BROWSER_STATE_KEY and SIGNED_IN_PROXY_URL (the screen worker's env; nothing is printed from it).
//   Marks the user's Foundit connection "connecting" (the owner's go in chat is the consent) WITHOUT queueing it, so no
//   worker on older code picks it up, then runs the connect here: Foundit's own login opens in a Chrome window on this
//   screen, through the user's own proxy. YOU sign in there: "Login via OTP", your number, the code Foundit texts you.
//   The script types nothing and reads no form; the session is sealed once Foundit's own account check answers signed in.
//   No first read is queued (Foundit has no reader). Prints the outcome and the connection's status, nothing else.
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
  const started = await startConnect(user.id, "foundit", async () => "here");
  if (!started.ok) throw new Error(`the connect did not start: ${started.reason}`);
  console.log("A Chrome window opens on this screen: sign in to Foundit there with Login via OTP (10 minutes).");
  const outcome = await runConnect(user.id, "foundit", { firstRun: false });
  const connection = await getConnection(user.id, "foundit");
  console.log(`outcome: ${outcome}; connection: ${connection?.status ?? "none"}${connection?.accountLabel ? " (named)" : ""}${connection?.lastError ? `; ${connection.lastError}` : ""}`);
  await db.$disconnect();
  process.exit(outcome === "connected" ? 0 : 1);
})().catch((error) => {
  console.error(`FAIL foundit-connect: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
