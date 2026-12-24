/**
 * Reads the card details of a chat (`encrypted_card_meta`) on this device and decides whether
 * the chat waits for the user (docs/plans/timeline-interface/wire-contract.md, sections 1 and 2).
 *
 * Read only: no server call and no write. The details are encrypted with the chat key by the
 * same function as the chat summary. Chats without the field (every chat while card details are
 * off) return at once. Whatever cannot be read is left out, never guessed.
 */
import { chatDB } from '@openmates/ui/src/services/db';
import { chatKeyManager } from '@openmates/ui/src/services/encryption/ChatKeyManager';
import {
	computeKeyFingerprint4Bytes,
	decryptWithChatKey
} from '@openmates/ui/src/services/encryption/MessageEncryptor';
import type { Chat } from '@openmates/ui/src/types/chat';
import type { CardMeta } from '../core/types';
import { parseCardMeta } from './cardMetaShape';

/** The user's last message sits right before the last answer; a few more cover system notes. */
const NEWEST_MESSAGES = 8;

/** A chat record that may carry the field. */
type ChatWithCardMeta = Chat & { encrypted_card_meta?: string | null };

/**
 * Per chat, the encrypted details that could not be read, with the key they were tried with.
 * The timeline reads every chat again on each sync event: this keeps one bad value from being
 * decrypted and reported each time, while a new value or another key is tried again.
 */
const unreadable = new Map<string, string>();
/** Failures already reported, by the same rule. */
const reported = new Set<string>();

/** Reports a failure once, with its reason only: no content and no chat id. */
function reportOnce(id: string, reason: string): void {
	if (reported.has(id)) return;
	reported.add(id);
	console.warn(`[timeline] Card details left out: ${reason}`);
}

const errorName = (error: unknown): string => (error instanceof Error ? error.name : typeof error);
const ms = (t: number): number => (t < 1e12 ? t * 1000 : t);

/**
 * Decrypts the card details of a chat with its chat key. `undefined` when the chat has none, its
 * key is not on this device yet, or the value cannot be read. A single field of the wrong shape is
 * left out and the rest is kept.
 */
export async function readCardMeta(chat: Chat): Promise<CardMeta | undefined> {
	const encrypted = (chat as ChatWithCardMeta).encrypted_card_meta;
	if (!encrypted) return undefined;

	const key = await chatKeyManager.getKey(chat.chat_id);
	if (!key) {
		reportOnce(`${chat.chat_id}:key`, 'the chat key is not on this device yet');
		return undefined;
	}
	const attempt = `${computeKeyFingerprint4Bytes(key).join('.')}:${encrypted}`;
	if (unreadable.get(chat.chat_id) === attempt) return undefined;

	const plain = await decryptWithChatKey(encrypted, key, {
		chatId: chat.chat_id,
		fieldName: 'encrypted_card_meta'
	});
	const parsed = plain === null ? undefined : parseCardMeta(plain);
	if (!parsed) {
		unreadable.set(chat.chat_id, attempt);
		reportOnce(
			`${chat.chat_id}:${attempt}`,
			plain === null ? 'they do not decrypt' : 'they are not card details of a known version'
		);
		return undefined;
	}
	if (parsed.dropped.length > 0) {
		reportOnce(`${chat.chat_id}:${attempt}`, `wrong shape of ${parsed.dropped.join(', ')}`);
	}
	return parsed.meta;
}

/**
 * Card details of a chat for its card. They hold a `question` only while it is open: a chat that
 * is not running and has a `question` here needs the user. Never rejects, because the timeline
 * reads all chats together and one unreadable chat must not take the others down.
 */
export async function readCardDetails(chat: Chat): Promise<CardMeta | undefined> {
	let meta: CardMeta | undefined;
	try {
		meta = await readCardMeta(chat);
		if (!meta?.question || (await isOpen(chat, meta.updatedAt))) return meta;
	} catch (error) {
		reportOnce(`${chat.chat_id}:read`, `reading failed (${errorName(error)})`);
	}
	return meta && { ...meta, question: undefined };
}

/**
 * True only when the user is known not to have written since the question was asked: no stored
 * user message is newer, and nothing newer happened in the chat that this device has not loaded.
 * `last_edited_overall_timestamp` moves with every message, also one sent on another device. When
 * it is newer than both the question and the newest stored message, the user may have answered
 * there, so the question is not shown.
 */
async function isOpen(chat: Chat, askedAt: number): Promise<boolean> {
	const { messages } = await chatDB.getMessageWindowForChat(chat.chat_id, {
		limit: NEWEST_MESSAGES
	});
	if (messages.some((m) => m.role === 'user' && ms(m.created_at) > askedAt)) return false;
	const newestKnown = Math.max(askedAt, ...messages.map((m) => ms(m.created_at)));
	return ms(chat.last_edited_overall_timestamp) <= newestKnown;
}
