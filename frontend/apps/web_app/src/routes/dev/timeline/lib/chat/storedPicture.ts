/**
 * The picture the card keeps for one answer (data/pictureStore.ts), as the picture of that answer in
 * the chat: the same one the card shows. A picture made for another answer is never returned.
 */
import { chatDB } from '@repo/ui';
import type { CardPicture } from '../core/types';
import { keptPicture } from '../data/pictureStore';

export interface StoredPicture {
	picture: CardPicture;
	/** It counts as a real picture, also when it is drawn of words. */
	stored: true;
	missing: false;
	release: () => void;
}

/** The picture kept for exactly this answer, if there is one that says something. */
export async function storedPictureOf(chatId: string, answerId: string, tint: string): Promise<StoredPicture | undefined> {
	const version = Number((await chatDB.getChat(chatId))?.messages_v ?? 0);
	const kept = (await keptPicture(chatId, version).catch(() => undefined))?.picture;
	if (!kept || !('drawn' in kept) || kept.answer !== answerId) return undefined;
	const d = kept.drawn;
	if (!(d.heading || d.rows?.length || d.figure || d.code || d.info)) return undefined;
	return { picture: { kind: 'text', drawn: { ...d, tint } }, stored: true, missing: false, release: () => {} };
}
