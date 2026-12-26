/**
 * Which older chats may be sent to get a picture, and what of them. Only a person's own
 * ordinary chats: never a hidden, locked, temporary, team or shared one, one shared by a link, or
 * one in which there was a call or in which chats talked to each other. A chat this device is not
 * sure about stays out.
 */
import { chatDB, type Chat, type Message } from '@repo/ui';
import { isLegalChat, isPublicChat } from '@repo/ui/demo_chats';
import { getApiEndpoint } from '@openmates/ui/src/config/api';
import { fetchAuthenticatedChatMessageWindow } from '@openmates/ui/src/services/authenticatedChatMessageWindow';
import { hiddenChatService } from '@openmates/ui/src/services/hiddenChatService';
import { wordsOf } from '../card/result';
import { conversationChatId } from '../conversation/api.svelte';
import { MAX_MESSAGES, type CardText } from './askCard';
import { newestMessages, queued, startOf, type PagePlace } from './chatContent';
import { mayKeep } from './pictureStore';

/** Messages read at once, the most the server gives; and how many such pages of one chat. */
const PAGE = 100;
const MAX_PAGES = 5;

/** What the app's database puts in place of a message it cannot read, or not yet. */
const UNREADABLE = new Set(['[Content decryption failed]', '[Decrypting...]']);
/** The app's own notes of a call, of chats that talk to each other, and of the conversation. */
const NOTE = /"(?:voice_call|chat_orchestration|orchestrator_[a-z_]+)"/;

/** What the chat's own data says; cheap, asked for every chat. */
export function looksOrdinary(chat: Chat | null | undefined): chat is Chat {
	return (
		!!chat &&
		mayKeep(chat) &&
		!chat.chat_visibility &&
		!chat.participant_user_hashes?.length &&
		// A yes is enough to leave it out; a no is worth nothing here, see `surelyNotShared`.
		!chat.is_shared &&
		!chat.encrypted_shared_short_url &&
		!chat.is_anonymous &&
		!chat.parent_id &&
		!chat.is_sub_chat &&
		!chat.creator_chat_id &&
		!!chat.encrypted_chat_key &&
		!isLegalChat(chat.chat_id) &&
		!isPublicChat(chat.chat_id) &&
		chat.chat_id !== conversationChatId()
	);
}

/** Also opens the chat's key: a locked chat looks like any other until then. */
export async function isOrdinary(chat: Chat | null | undefined): Promise<boolean> {
	if (!looksOrdinary(chat) || !chat.encrypted_chat_key) return false;
	const { chatKey, isHidden, isHiddenCandidate } = await hiddenChatService.tryDecryptChatKey(chat.encrypted_chat_key);
	return chatKey !== null && !isHidden && !isHiddenCandidate;
}

/**
 * Whether the server's own record of the chat says that it is not shared, by a link or otherwise.
 * What this device knows is not enough: it may not have been told, and a chat shared on another
 * device can still look unshared here. Anything but a clear no counts as shared.
 */
export async function surelyNotShared(chatId: string, signal: AbortSignal): Promise<boolean> {
	const response = await fetch(getApiEndpoint('/v1/chats/metadata/batch'), {
		method: 'POST',
		credentials: 'include',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ chat_ids: [chatId], include_share_state: true }),
		signal
	});
	if (!response.ok) return false;
	const { chats } = (await response.json()) as { chats?: { id?: string; is_shared?: boolean | null }[] };
	return chats?.find(({ id }) => id === chatId)?.is_shared === false;
}

/** `texts`: may be sent. `never`: this chat stays out. `later`: not in this visit. */
export type Choice = { texts: CardText[] } | 'never' | 'later' | undefined;

/** What of an ordinary chat may be sent. Undefined when aborted; rejects when the chat could not be read. */
export async function textsOf(chat: Chat, signal: AbortSignal): Promise<Choice> {
	const messages = await everyMessage(chat, signal);
	return messages && (messages === 'too long' ? 'never' : choose(messages));
}

export function choose(messages: Message[]): Exclude<Choice, undefined> {
	if (messages.some(isNote)) return 'never';
	if (messages.some((m) => typeof m.content !== 'string' || UNREADABLE.has(m.content) || m.status === 'streaming')) return 'later';
	const said = [...messages]
		.sort((a, b) => a.created_at - b.created_at)
		.flatMap((m): CardText[] => (m.role === 'user' || m.role === 'assistant' ? [{ role: m.role, content: wordsOf(m.content ?? '') }] : []))
		.filter((m) => m.content);
	// Without an answer there is nothing to make a card of yet.
	return said.at(-1)?.role === 'assistant' ? { texts: said.slice(-MAX_MESSAGES) } : 'later';
}

const isNote = (m: Message): boolean =>
	!!m.sender_name?.startsWith('chat:') || m.message_id.includes('-voice-call-') || (m.role === 'system' && NOTE.test(m.content ?? ''));

/**
 * All messages of the chat: a call at its beginning counts as much as one yesterday. From this
 * device when it holds them all, else page by page through the slow queue of the cards.
 */
async function everyMessage(chat: Chat, signal: AbortSignal): Promise<Message[] | 'too long' | undefined> {
	const id = chat.chat_id;
	const here = await chatDB.getMessagesForChat(id);
	if (here.length > 0 && here.length >= chat.messages_v) return here;
	const newest = await queued(() => newestMessages(id, PAGE, false), signal, () => true);
	if (!newest) return undefined;
	const all = new Map(newest.messages.map((m) => [m.message_id, m]));
	let from = newest.from;
	// The newest page may end where the app shortened the chat, although older messages exist.
	let more = newest.hasOlder || all.size < chat.messages_v;
	for (let page = 1; more; page++) {
		if (page === MAX_PAGES || !from) return 'too long';
		const older = await queued(() => pageBefore(id, from as PagePlace), signal, () => true);
		if (!older) return undefined;
		for (const m of older.messages) all.set(m.message_id, m);
		const next = startOf(older);
		more = older.hasMoreBefore;
		// The same place again would never end.
		from = next?.id === from.id ? null : next;
	}
	return [...all.values()];
}

const pageBefore = (chatId: string, from: PagePlace): ReturnType<typeof fetchAuthenticatedChatMessageWindow> =>
	fetchAuthenticatedChatMessageWindow(chatId, {
		direction: 'before',
		limit: PAGE,
		beforeTimestamp: from.createdAt,
		beforeMessageId: from.id,
		respectCompressionBoundary: false
	});
