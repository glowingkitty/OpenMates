/** Whether private details were hidden in a file: today's view then offers to show them, and stays. */
import { loadEmbedPIIMappings } from '@openmates/ui/src/components/enter_message/services/codeEmbedService';
import { getExampleChatEmbedPiiMappings } from '@openmates/ui/src/demo_chats/exampleChatStore';
import { isPublicChat } from '../chat/publicChat';

export async function hidesDetails(embedId: string, chatId: string | null | undefined): Promise<boolean> {
	if (!embedId) return false;
	const hidden = chatId && isPublicChat(chatId) ? getExampleChatEmbedPiiMappings(embedId, chatId) : await loadEmbedPIIMappings(embedId);
	return !!hidden?.length;
}
