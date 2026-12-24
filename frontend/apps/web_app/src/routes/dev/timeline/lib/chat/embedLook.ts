/**
 * What a preview in the words of an answer is: a page, map or chart ("visual"), which becomes the
 * picture above the words, or something to read ("plain"), which stays in them. Known already while
 * it is still being written, so a page never stands in the words first and is taken out later.
 */
import { resolveEmbed, resolveEmbedForOpen } from '@openmates/ui/src/services/embedResolver';
import { openEmbed } from '../card/result';
import { VISUAL_KINDS } from '../core/types';
import { queued } from '../data/chatContent';

export interface EmbedLook {
	look: 'visual' | 'plain';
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
	const visual = !!opened && VISUAL_KINDS.includes(opened.kind);
	return { look: visual ? 'visual' : 'plain', final: embed.status === 'finished' };
}
