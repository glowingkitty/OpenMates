/**
 * Card details of a chat (`encrypted_card_meta`), read on this device.
 *
 * The details are encrypted with the chat key by the same function as the chat summary
 * (docs/plans/timeline-interface/wire-contract.md, section 1). The back end that stores and
 * syncs the field is not live yet: until it is, no chat carries the field, `readCardMeta`
 * answers `undefined` and `writeCardMeta` refuses. Nothing is ever filled in or guessed.
 */
import type { Chat } from '@openmates/ui/src/types/chat';
import { chatKeyManager } from '@openmates/ui/src/services/encryption/ChatKeyManager';
import { decryptWithChatKey } from '@openmates/ui/src/services/encryption/MessageEncryptor';
import type { CardMeta } from '../core/types';

/** Only version this reader understands; other versions are ignored. */
const CARD_META_VERSION = 1;

/** A chat record once the back end delivers the field. */
type ChatWithCardMeta = Chat & { encrypted_card_meta?: string | null };

/** Raised when card details cannot be stored because the back end part is not live. */
export class CardMetaNotAvailableError extends Error {
	constructor() {
		super('Card details are not available yet');
		this.name = 'CardMetaNotAvailableError';
	}
}

function isCardMeta(value: unknown): value is CardMeta {
	if (typeof value !== 'object' || value === null) return false;
	const meta = value as Partial<CardMeta>;
	return meta.v === CARD_META_VERSION && typeof meta.updatedAt === 'number';
}

/**
 * Decrypts the card details of a chat with its chat key.
 * Returns `undefined` when the chat has none, its key is not on this device, or the blob
 * cannot be read; the last two are reported without any content.
 */
export async function readCardMeta(chat: Chat): Promise<CardMeta | undefined> {
	const encrypted = (chat as ChatWithCardMeta).encrypted_card_meta;
	if (!encrypted) return undefined;

	const key = await chatKeyManager.getKey(chat.chat_id);
	if (!key) {
		console.warn(`[timeline] No chat key for the card details of chat ${chat.chat_id}`);
		return undefined;
	}

	const plain = await decryptWithChatKey(encrypted, key, {
		chatId: chat.chat_id,
		fieldName: 'encrypted_card_meta'
	});
	if (plain === null) return undefined; // decryptWithChatKey has reported the reason

	let parsed: unknown;
	try {
		parsed = JSON.parse(plain);
	} catch {
		console.error(`[timeline] Card details of chat ${chat.chat_id} are not valid JSON`);
		return undefined;
	}
	if (!isCardMeta(parsed)) {
		console.warn(`[timeline] Card details of chat ${chat.chat_id} have an unknown version`);
		return undefined;
	}
	return parsed;
}

/** Stores card details. Refuses until the back end part is live, so nothing is lost silently. */
export async function writeCardMeta(_chatId: string, _meta: CardMeta): Promise<void> {
	throw new CardMetaNotAvailableError();
}
