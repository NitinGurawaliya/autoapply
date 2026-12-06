// Y19 (docs/whatsapp-onboarding/TDD.md 4.14.4): the WhatsApp Flows on our WABA. Prints ids, statuses and Meta's
// validation messages; never the token, never a number.
//   npx tsx scripts/whatsapp-flows.ts create            a new draft preferences Flow from src/modules/whatsapp/flows.ts
//   npx tsx scripts/whatsapp-flows.ts update <id>       the draft's Flow JSON replaced with the current one
//   npx tsx scripts/whatsapp-flows.ts status <id>       status and validation errors
//   npx tsx scripts/whatsapp-flows.ts send <id> <+phone> [draft]   one form to a number whose 24-hour window is open
//   npx tsx scripts/whatsapp-flows.ts publish <id>      publish (Meta asks a verified business); then WHATSAPP_PREFS_FLOW_ID=<id>
import "dotenv/config";
import { homeCountryId, prefsFlowJson, PREFS_SCREEN, PREFS_TOKEN } from "../src/modules/whatsapp/flows";

const version = process.env.WHATSAPP_GRAPH_VERSION || "v25.0";
const token = process.env.WHATSAPP_ACCESS_TOKEN;
const waba = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
const graph = (path: string) => `https://graph.facebook.com/${version}/${path}`;
const auth = { Authorization: `Bearer ${token}` };

type Problem = { error?: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string } };
function show(label: string, status: number, body: unknown) {
  const b = body as Problem & { id?: string; success?: boolean; status?: string; name?: string; validation_errors?: Array<{ error?: string; message?: string; pointers?: Array<{ path?: string }> }>; messages?: unknown[] };
  if (b?.error) {
    console.log(`${label}: HTTP ${status} error ${b.error.code}${b.error.error_subcode ? `/${b.error.error_subcode}` : ""}: ${b.error.error_user_msg ?? b.error.message}`);
    return false;
  }
  console.log(`${label}: HTTP ${status}${b?.id ? ` id=${b.id}` : ""}${b?.name ? ` name=${b.name}` : ""}${b?.status ? ` status=${b.status}` : ""}${b?.success !== undefined ? ` success=${b.success}` : ""}${b?.messages ? " sent" : ""}`);
  for (const v of b?.validation_errors ?? []) console.log(`  validation: ${v.error}: ${v.message} ${v.pointers?.map((p) => p.path).join(" ") ?? ""}`);
  return status < 300;
}

async function main() {
  if (!token || !waba || !phoneId) throw new Error("WHATSAPP_ACCESS_TOKEN, WHATSAPP_BUSINESS_ACCOUNT_ID and WHATSAPP_PHONE_NUMBER_ID are needed");
  const [command, id, phone, mode] = process.argv.slice(2);
  if (command === "create") {
    const response = await fetch(graph(`${waba}/flows`), { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ name: `swipeapply_prefs_${Date.now()}`, categories: ["SIGN_UP"], flow_json: JSON.stringify(prefsFlowJson()) }) });
    show("create", response.status, await response.json());
  } else if (command === "update" && id) {
    const form = new FormData();
    form.append("file", new Blob([JSON.stringify(prefsFlowJson())], { type: "application/json" }), "flow.json");
    form.append("name", "flow.json");
    form.append("asset_type", "FLOW_JSON");
    const response = await fetch(graph(`${id}/assets`), { method: "POST", headers: auth, body: form });
    show("update", response.status, await response.json());
  } else if (command === "status" && id) {
    const response = await fetch(graph(`${id}?fields=id,name,status,validation_errors`), { headers: auth });
    show("status", response.status, await response.json());
  } else if (command === "send" && id && phone) {
    const parameters = {
      flow_message_version: "3",
      flow_token: PREFS_TOKEN,
      flow_id: id,
      flow_cta: "Fill in",
      flow_action: "navigate",
      flow_action_payload: { screen: PREFS_SCREEN, data: { home: homeCountryId("India") } },
      ...(mode === "draft" ? { mode: "draft" } : {}),
    };
    const body = { messaging_product: "whatsapp", recipient_type: "individual", to: phone.replace(/^\+/, ""), type: "interactive", interactive: { type: "flow", body: { text: "Test of the preferences form (Y19). Fill it in and tap Done." }, action: { name: "flow", parameters } } };
    const response = await fetch(graph(`${phoneId}/messages`), { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    show("send", response.status, await response.json());
  } else if (command === "publish" && id) {
    const response = await fetch(graph(`${id}/publish`), { method: "POST", headers: auth });
    show("publish", response.status, await response.json());
  } else {
    console.log("usage: create | update <id> | status <id> | send <id> <+phone> [draft] | publish <id>");
  }
}
main().catch((error) => {
  console.log(`ERR ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
