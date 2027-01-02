/**
 * Delete and download for an Incognito chat. It is only in this browser tab, so neither the saved chats
 * nor the server are asked, and its id is written down nowhere.
 */
import { incognitoChatService } from '@openmates/ui/src/services/incognitoChatService';
import { downloadChatAsZip } from '@openmates/ui/src/services/zipExportService';
import type { Chat } from '@openmates/ui/src/types/chat';

export async function deleteIncognito(chat: Chat): Promise<void> {
	await incognitoChatService.deleteChat(chat.chat_id);
}

export async function downloadIncognito(chat: Chat): Promise<void> {
	await downloadChatAsZip(chat, await incognitoChatService.getMessagesForChat(chat.chat_id));
}
