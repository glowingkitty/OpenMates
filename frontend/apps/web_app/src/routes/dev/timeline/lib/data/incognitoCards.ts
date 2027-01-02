/**
 * Incognito chats for the timeline. They exist only in this browser tab (`incognitoChatService`), so
 * nothing about them is looked up in the saved chats, in the name cache or on the server.
 */
import { incognitoChatService } from '@openmates/ui/src/services/incognitoChatService';
import type { Chat } from '@openmates/ui/src/types/chat';
import { firstMessageDisplayTitle } from '@openmates/ui/src/utils/chatDisplayTitle';
import { withHiddenWords } from './cardName';

/** Said by the service and by the switch whenever such a chat is added, changed or thrown away. */
export const INCOGNITO_EVENTS = ['incognitoChatsUpdated', 'incognitoChatsDeleted'];

/** Incognito belongs to the person alone: a team never shows these chats. */
export async function incognitoChats(teamId: string | null): Promise<Chat[]> {
	return teamId === null ? await incognitoChatService.getAllChats() : [];
}

/** What the card shows: the name the server gave with the answer, else the beginning of the first message. */
export async function incognitoLook(chat: Chat): Promise<{ title: string | null; firstWords: string | null; icon?: string; category?: string }> {
	const messages = await incognitoChatService.getMessagesForChat(chat.chat_id);
	const named = chat.title?.trim();
	const title = named ? withHiddenWords(named, messages) || null : null;
	const first = messages.find((message) => message.role === 'user');
	const said = typeof first?.content === 'string' ? first.content : '';
	const firstWords = title || !first ? null : firstMessageDisplayTitle([{ role: 'user', content: withHiddenWords(said, [first]) }]) || null;
	return { title, firstWords, icon: chat.icon ?? undefined, category: chat.category ?? undefined };
}
