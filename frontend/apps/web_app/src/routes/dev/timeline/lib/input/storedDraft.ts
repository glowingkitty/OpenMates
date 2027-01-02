/**
 * The draft a chat already has on the server or from another device (`encrypted_draft_md`): opening
 * the card puts its words into the field once, through the app's own decryption, as text only and
 * never over words that are already there. Sending clears the stored draft through the app's own
 * service. Saving new drafts is not part of the new interface yet.
 */
import { chatDB, chatSyncService } from '@repo/ui';
import { decryptWithMasterKey } from '@openmates/ui/src/services/cryptoService';
import { keepWords, readOpen, wordsOf, writeOpen } from './drafts';

/** A draft with a file or a result in it is drawn by the current app only; its words are left alone. */
const NOT_TEXT = /\]\(embed:|\[!\]\(|```json|\{\s*"type"\s*:\s*"(?:file|embed)/;
const TRIES = 8;
const WAIT_MS = 250;

/** The field's html for plain words: nothing in them is read as markup, lines stay lines. */
export function htmlOfWords(words: string): string {
	return words
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.split('\n')
		.join('<br>');
}

const isEmptyHtml = (html: string): boolean => html.replace(/<[^>]*>|&nbsp;|\u00a0/g, '').trim() === '';

/** The words of an encrypted draft, or null when there are none or the draft is more than text. */
export async function wordsOfDraft(
	encrypted: string | null | undefined,
	decrypt: (value: string) => Promise<string | null> = decryptWithMasterKey
): Promise<string | null> {
	if (!encrypted) return null;
	// The key may not be here yet right after a start.
	for (let attempt = 0; attempt < TRIES; attempt += 1) {
		const plain = await decrypt(encrypted);
		if (plain !== null) {
			const words = plain.trim();
			return words && !NOT_TEXT.test(words) ? words : null;
		}
		await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
	}
	return null;
}

const restored = new Set<string>();

/** Once per card and page: its stored words go into an empty field of that card. True when they were put there. */
export async function restoreStoredDraft(
	place: string,
	encrypted?: string | null,
	decrypt?: (value: string) => Promise<string | null>
): Promise<boolean> {
	if (!place || restored.has(place)) return false;
	restored.add(place);
	const words = await wordsOfDraft(encrypted ?? (await chatDB.getChat(place))?.encrypted_draft_md, decrypt);
	if (!words) return false;
	// Whatever was typed while the draft was decrypted is the person's own and stays.
	const open = readOpen(place);
	if (open !== undefined ? !isEmptyHtml(open) : wordsOf(place) !== '') return false;
	const html = htmlOfWords(words);
	keepWords(place, html);
	writeOpen(place, html);
	return true;
}

/** After a message to this chat went out: the draft that was stored for it is deleted, as the current app does. */
export async function clearStoredDraft(chatId: string): Promise<void> {
	const chat = await chatDB.getChat(chatId);
	if (!chat?.encrypted_draft_md) return;
	await chatSyncService.sendDeleteDraft(chatId);
}

/** For tests. */
export const forgetRestored = (): void => restored.clear();
