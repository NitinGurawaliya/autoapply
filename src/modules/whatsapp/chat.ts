import { WhatsAppSendError, type WhatsAppClient } from "./client";
import { converse, type ConversationDeps, type FunnelNote } from "./conversation";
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
  client: Pick<WhatsAppClient, "sendText" | "sendButtons" | "markRead">;
  conversation: ConversationDeps;
  track: (note: FunnelNote, userId: string) => Promise<void>;
  warn?: (what: string) => void;
};

export async function handleLinkedMessage(link: LinkRow, message: InboundMessage, deps: ChatDeps): Promise<void> {
  const { store, client } = deps;
  // The read receipt and the typing dots while the cards load: a courtesy, never an error.
  await client.markRead(message.wamid, { typing: true });
  const turn = await converse({ userId: link.userId, morningAt: link.morningAt, state: readState(link.state), message }, deps.conversation);

  const target = { to: message.from, userId: link.userId };
  for (const reply of turn.replies) {
    try {
      if (reply.buttons) await client.sendButtons(target, reply.text, reply.buttons, reply.footer);
      else await client.sendText(target, reply.text);
    } catch (error) {
      // A message that fails to send is logged by kind and dropped: a retry of the job would run the swipe again.
      deps.warn?.(error instanceof WhatsAppSendError ? `reply_not_sent:${error.kind}` : "reply_not_sent");
    }
  }
  await store.saveState(link.userId, turn.state);
  for (const note of turn.funnel) await deps.track(note, link.userId).catch(() => undefined);
}
