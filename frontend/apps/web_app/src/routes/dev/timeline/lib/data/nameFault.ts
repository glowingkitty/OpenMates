/**
 * Counts the cards without a generated name by cause and says the counts in the console, so that a
 * missing name can be told from one that is stored but cannot be read.
 *
 * Read only: it reads the stored records again and tries the stored names with the chats' keys by
 * the app's own functions. The line holds counts and causes; never a chat id, title, message text,
 * key or fingerprint.
 */
import { chatDB } from '@openmates/ui/src/services/db';
import { chatKeyManager } from '@openmates/ui/src/services/encryption/ChatKeyManager';
import {
	computeKeyFingerprint4Bytes,
	decryptWithChatKey
} from '@openmates/ui/src/services/encryption/MessageEncryptor';
import type { Chat } from '@openmates/ui/src/types/chat';

/** What one call of the shared name cache gave: nothing at all, a look without a name, or a name. */
export type LookResult = 'nothing' | 'no name' | 'name';

/** The last calls of the name cache per chat, as `cards.svelte.ts` made them. */
const looks = new Map<string, LookResult[]>();

export function noteLooks(chatId: string, results: LookResult[]): void {
	looks.set(chatId, results);
}

/** Encrypted values start with "OM" and four bytes that tell which key they belong to. */
function madeWithKey(encrypted: string, key: Uint8Array): 'yes' | 'no' | 'not marked' {
	const head = atob(encrypted.slice(0, 8));
	if (!head.startsWith('OM')) return 'not marked';
	const mark = computeKeyFingerprint4Bytes(key);
	return mark.every((byte, i) => head.charCodeAt(i + 2) === byte) ? 'yes' : 'no';
}

type Kind = 'missing' | 'empty' | 'unreadable';
interface Fault {
	kind: Kind;
	cause: string;
}
const unreadable = (cause: string): Fault => ({ kind: 'unreadable', cause });

async function faultOf(read: Chat): Promise<Fault> {
	const id = read.chat_id;
	const stored = await chatDB.getChat(id);
	const encrypted = stored?.encrypted_title ?? read.encrypted_title;
	if (!encrypted) return { kind: 'missing', cause: stored ? 'no name stored' : 'no name and no stored chat' };
	if (!read.encrypted_title) return unreadable('chat read before its name was stored');

	const key = chatKeyManager.getKeySync(id);
	if (!key) return unreadable(stored?.encrypted_chat_key ? 'key stored but not open' : 'no key stored');
	const name = await decryptWithChatKey(encrypted, key, { chatId: id, fieldName: 'encrypted_title' });
	if (name === null) return unreadable(`decryption failed, made with this key: ${madeWithKey(encrypted, key)}`);
	if (!name.trim()) return { kind: 'empty', cause: 'stored name is empty' };
	return unreadable(`name decrypts now, name cache gave: ${(looks.get(id) ?? []).join(' then ') || 'not asked'}`);
}

async function examine(read: Chat): Promise<Fault> {
	try {
		return await faultOf(read);
	} catch (error) {
		return unreadable(`could not be examined (${error instanceof Error ? error.name : typeof error})`);
	}
}

/** A card without a generated name, and whether the first message stands in for it. */
export interface NamelessCard {
	chat: Chat;
	hasFirstWords: boolean;
}

let latest = 0;
let said = '';

/** Says how many of all cards have no name, and why; the same counts are said only once. */
export async function reportNameless(cards: NamelessCard[], all: number): Promise<void> {
	const run = ++latest;
	const faults = await Promise.all(cards.map((card) => examine(card.chat)));
	// A newer read has begun meanwhile: its counts replace these.
	if (run !== latest) return;
	const kinds: Record<Kind, number> = { missing: 0, empty: 0, unreadable: 0 };
	const causes = new Map<string, number>();
	for (const { kind, cause } of faults) {
		kinds[kind] += 1;
		causes.set(cause, (causes.get(cause) ?? 0) + 1);
	}
	const parts = [
		`${cards.length} of ${all}`,
		`missing ${kinds.missing}, empty ${kinds.empty}, unreadable ${kinds.unreadable}`,
		`first message shown ${cards.filter((card) => card.hasFirstWords).length}`,
		...[...causes].sort(([a], [b]) => a.localeCompare(b)).map(([cause, count]) => `${count} x ${cause}`)
	];
	const line = `[timeline] cards without a name: ${parts.join(' | ')}`;
	if (line === said || (cards.length === 0 && !said)) return;
	said = line;
	console.warn(line);
}
