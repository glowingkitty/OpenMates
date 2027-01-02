/**
 * The chats that come with the app and belong to nobody: examples, tips and announcements. The pages
 * `/example/...`, `/tips/...` and `/intro/...` and the taps on such a notification lead to them.
 */
import type { Chat, Message } from '@repo/ui';
import {
	DEMO_CHATS,
	convertDemoChatToChat,
	getDemoMessages,
	getExampleChat,
	getPublicChatById,
	isPublicChat,
	translateDemoChat
} from '@repo/ui/demo_chats';

export { isPublicChat };

/** Null when the app has no such chat (any more), as after a mistyped or old address. */
export function publicChat(id: string): { chat: Chat; messages: Message[] } | null {
	const written = getPublicChatById(id);
	const chat = written ? convertDemoChatToChat(translateDemoChat(written)) : getExampleChat(id);
	const messages = chat ? getDemoMessages(id, DEMO_CHATS) : [];
	return chat && messages.length > 0 ? { chat, messages } : null;
}
