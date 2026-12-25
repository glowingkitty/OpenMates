/**
 * What a preview in the words of an answer is: a page, map, chart or the first page of a document ("visual"), which becomes the
 * picture above the words; something whose picture can be drawn or shown ("drawn"), which leaves the words
 * when that picture is made from it; or something to read ("plain"), which stays in them. Known already
 * while it is still being written, so a page never stands in the words first and is taken out later.
 */
import { resolveEmbed, resolveEmbedForOpen } from '@openmates/ui/src/services/embedResolver';
import { isVisual, openEmbed, type EmbedReader } from '../card/result';
import { queued } from '../data/chatContent';
import { imageAddress } from '../pictures/foundImage';
import { resultPicture } from '../pictures/results/resultPicture';
import { onlyWords } from './onlyWords';

export interface EmbedLook {
	look: 'visual' | 'drawn' | 'plain';
	/** The embed is complete; before that it is looked at again. */
	final: boolean;
}

/** Undefined while it cannot be told yet. `finished`: the answer is complete, so a missing embed is asked for. */
export async function lookOf(embedId: string, chatId: string, finished: boolean, signal: AbortSignal): Promise<EmbedLook | undefined> {
	const embed =
		(await resolveEmbed(embedId, { chatId, localOnly: true })) ??
		(finished ? await queued(() => resolveEmbedForOpen(embedId, { chatId }), signal) : undefined);
	if (signal.aborted) return undefined;
	// Nowhere to be found: the words then say so in its place, as in the current app.
	if (!embed) return finished ? { look: 'plain', final: false } : undefined;
	const opened = await openEmbed(embedId, async () => ({ ...embed, status: 'finished' }));
	const final = embed.status === 'finished';
	if (!opened) return { look: 'plain', final };
	if (isVisual(opened)) return { look: 'visual', final };
	const read: EmbedReader = async (id) => (await resolveEmbed(id, { chatId, localOnly: true })) ?? null;
	const drawn = !!imageAddress(opened.content) || !onlyWords({ kind: 'text', drawn: await resultPicture(opened, '', read) });
	return { look: drawn ? 'drawn' : 'plain', final };
}
