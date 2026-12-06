import { respond, type AgentDeps } from "./agent";
import { WhatsAppSendError, type SendTarget, type WhatsAppClient } from "./client";
import { converse, type ConversationDeps, type FunnelNote, type Reply } from "./conversation";
import { copy } from "./copy";
import { onboardMessage, testReset, wantsOnboarding, type OnboardDeps } from "./onboard";
import { documentProblem, isMediaId } from "./resume";
import { readState } from "./state";
import type { LinkRow, Store } from "./store";
import type { InboundMessage } from "./webhook";

/**
 * Phase Y, Y3 (docs/whatsapp/TDD.md 4.2, 4.4): one message from a linked user, end to end. Reads the stored state, runs the
 * conversation, sends what it returns, stores the new state and records what happened. Dependencies come in, so this is
 * tested offline with stubs (scripts/whatsapp-test.ts); worker.ts binds the real ones. Nothing here logs a number or a text.
 */

export type ChatDeps = {
  store: Store;
  client: Pick<WhatsAppClient, "sendText" | "sendButtons" | "sendList" | "markRead">;
  conversation: ConversationDeps;
  track: (note: FunnelNote, userId: string) => Promise<void>;
  warn?: (what: string) => void;
  /** Y6: the conversational agent (agent.ts). Left out (Y3 to Y5's tests), free text gets the rules alone. */
  agent?: AgentDeps;
  /** Y11: `app` or `login` gets a one-time sign-in link (null while sign-in by number is off: the message goes on as before). */
  signInUrl?: (userId: string, phone: string) => Promise<string | null>;
  /** Y13: queues `whatsapp-resume` for this document (S3). Left out, a document goes to the conversation as before. */
  readResume?: (userId: string, mediaId: string, phone: string) => Promise<void>;
  /** Y14: onboarding (onboard.ts), set only with WHATSAPP_ONBOARDING=1. A user onboarding never reaches the agent. */
  onboard?: OnboardDeps;
};

/**
 * Y13 (TDD 4.5 S3): a linked user's PDF asks Replace or No (the media id rides in the button id, so nothing is kept for
 * the tap); Replace queues the job, whose reply comes later as an internal event. Null when the message is not about a
 * resume. Never while a question is open: there the conversation answers.
 */
export function resumeTurn(message: InboundMessage): { reply: Reply; mediaId?: string } | null {
  if (message.kind === "document") {
    const problem = documentProblem(message);
    if (problem === "not_pdf") return { reply: { text: copy.resumeNotPdf } };
    if (problem === "too_big") return { reply: { text: copy.resumeTooBig } };
    if (!message.mediaId || !isMediaId(message.mediaId)) return { reply: { text: copy.resumeNotReceived } };
    return { reply: { text: copy.replaceResume, buttons: [{ id: `${copy.replaceButton.id}:${message.mediaId}`, title: copy.replaceButton.title }, copy.keepButton] } };
  }
  if (message.kind !== "button") return null;
  if (message.payload === copy.keepButton.id) return { reply: { text: copy.resumeKept } };
  const prefix = `${copy.replaceButton.id}:`;
  if (!message.payload?.startsWith(prefix)) return null;
  const mediaId = message.payload.slice(prefix.length);
  if (!isMediaId(mediaId)) return { reply: { text: copy.resumeNotReceived } };
  return { reply: { text: copy.resumeReceived }, mediaId };
}

/** Y11: the words that ask for the web app. */
export function asksForApp(message: InboundMessage) {
  return message.kind === "text" && /^\s*(app|login|log in|sign in|signin|website|web app|open app|open the app)\s*[.!?]?\s*$/i.test(message.text ?? "");
}

/** One reply as the message type it needs: buttons, a list (Y4's questions) or text. */
export function sendReply(client: Pick<WhatsAppClient, "sendText" | "sendButtons" | "sendList">, target: SendTarget, reply: Reply) {
  if (reply.buttons) return client.sendButtons(target, reply.text, reply.buttons, reply.footer);
  if (reply.list) return client.sendList(target, reply.text, reply.list.label, reply.list.rows, reply.footer);
  return client.sendText(target, reply.text);
}

export async function handleLinkedMessage(link: LinkRow, message: InboundMessage, deps: ChatDeps): Promise<void> {
  const { store, client } = deps;
  // The read receipt and the typing dots while the cards load and the agent's model answers (Y6): a courtesy, never an error.
  // Y17: not waited for (it never throws); the webhook already showed the dots, this refreshes them while the step runs.
  void client.markRead(message.wamid, { typing: true });
  // Y17: a test number's "reset" from any mode (a finished onboarding is in the chat, where the agent would answer it).
  if (deps.onboard && (await testReset(link, message, deps.onboard))) return;
  const state = readState(link.state);
  // Y11: a sign-in link for the web, never while a question is open (there the text is the answer).
  if (deps.signInUrl && state?.mode !== "ask" && asksForApp(message)) {
    const url = await deps.signInUrl(link.userId, message.from);
    if (url) {
      try {
        await client.sendText({ to: message.from, userId: link.userId }, copy.signInLink(url));
      } catch (error) {
        deps.warn?.(error instanceof WhatsAppSendError ? `reply_not_sent:${error.kind}` : "reply_not_sent");
      }
      return;
    }
  }
  // Y14: onboarding, or a user with no resume yet (the web's "Or finish on WhatsApp"): fixed steps, never the agent.
  if (deps.onboard && (await wantsOnboarding(link, deps.onboard))) {
    await onboardMessage(link, message, deps.onboard);
    return;
  }
  // Y13: a resume sent as a document, and the Replace or No that follows it.
  const resume = deps.readResume && state?.mode !== "ask" ? resumeTurn(message) : null;
  if (resume && deps.readResume) {
    try {
      if (resume.mediaId) await deps.readResume(link.userId, resume.mediaId, message.from);
      await sendReply(client, { to: message.from, userId: link.userId }, resume.reply);
    } catch (error) {
      deps.warn?.(error instanceof WhatsAppSendError ? `reply_not_sent:${error.kind}` : "resume_not_queued");
    }
    return;
  }
  const input = { userId: link.userId, morningAt: link.morningAt, state, message, optedOutAt: link.optedOutAt, pausedUntil: link.pausedUntil, timezone: link.timezone };
  const turn = deps.agent ? await respond({ ...input, dropsPerDay: link.dropsPerDay }, deps.conversation, deps.agent) : await converse(input, deps.conversation);
  // Y5: stop confirmed, start (or any message after a stop), pause N days. Written before the replies go, so a reply that
  // fails to send never leaves the user stopped or paused against their word.
  if (turn.link) await store.updateConsent(link.userId, turn.link);

  for (const reply of turn.replies) {
    try {
      await sendReply(client, { to: message.from, userId: link.userId, applicationId: reply.applicationId ?? null }, reply);
    } catch (error) {
      // A message that fails to send is logged by kind and dropped: a retry of the job would run the swipe again.
      deps.warn?.(error instanceof WhatsAppSendError ? `reply_not_sent:${error.kind}` : "reply_not_sent");
    }
  }
  await store.saveState(link.userId, turn.state);
  for (const note of turn.funnel) await deps.track(note, link.userId).catch(() => undefined);
}
