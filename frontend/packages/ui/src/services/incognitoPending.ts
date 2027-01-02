/**
 * Questions of an Incognito chat that wait for a connection. The chat is only in this browser tab
 * (`incognitoChatService`), so the resend that looks through the saved messages after a reconnect never
 * finds them; this one looks in the tab. Nothing is stored anywhere else.
 */
import type { Message } from "../types/chat";
import { chatDB } from "./db";
import { incognitoChatService } from "./incognitoChatService";
import { isMessageInPreparation } from "./messagesInPreparation";

type Row = Pick<Message, "chat_id" | "message_id">;

/** Incognito questions that are on their way again. */
const resending = new Set<string>();

/**
 * True while an Incognito question is sent again. If its chat is gone by then, for example because
 * Incognito was switched off, the question must not leave as one of an ordinary, saved chat.
 */
export const isIncognitoResend = (messageId: string): boolean => resending.has(messageId);

/** Notes the status where the message is: in the tab for an Incognito chat, else in the saved messages. */
export async function setMessageStatus(row: Row, status: Message["status"]): Promise<void> {
  if (await incognitoChatService.getChat(row.chat_id)) {
    await incognitoChatService.updateMessage(row.chat_id, row.message_id, (current) => ({ ...current, status }));
  } else {
    await chatDB.updateMessageStatus(row.message_id, status);
  }
}

export interface IncognitoResendHost {
  connected(): boolean;
  send(message: Message): Promise<void>;
  /** Says the new status to whoever shows the message. */
  tell(row: Row, status: Message["status"]): void;
}

/** Sends every waiting Incognito question once, in the order in which they were asked. */
export async function resendWaitingIncognito(host: IncognitoResendHost): Promise<void> {
  const put = async (row: Row, status: Message["status"]): Promise<void> => {
    await setMessageStatus(row, status);
    host.tell(row, status);
  };
  const stored = async (row: Row): Promise<Message | undefined> =>
    (await incognitoChatService.getMessagesForChat(row.chat_id)).find((one) => one.message_id === row.message_id);

  for (const chat of await incognitoChatService.getAllChats()) {
    const rows = [...(await incognitoChatService.getMessagesForChat(chat.chat_id))];
    for (const { chat_id, message_id } of rows) {
      if (!host.connected()) return;
      // Read anew: an earlier question of this list took its time, and the chat may have been deleted.
      const row = await stored({ chat_id, message_id });
      if (row?.role !== "user" || row.status !== "waiting_for_internet" || isMessageInPreparation(message_id)) continue;
      resending.add(message_id);
      try {
        await put(row, "sending");
        await host.send({ ...row, status: "sending" });
      } catch (error) {
        console.error(`[IncognitoPending] Question ${message_id} could not be sent again:`, error);
        // The sender notes why it failed; only a question it left untouched waits for the next connection.
        if ((await stored(row))?.status === "sending") await put(row, "waiting_for_internet");
      } finally {
        resending.delete(message_id);
      }
    }
  }
}
