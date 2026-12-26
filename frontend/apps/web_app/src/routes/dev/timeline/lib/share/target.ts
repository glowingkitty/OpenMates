/**
 * Which result a link of an answer opens: the embed of the answer that its picture was made from.
 * A picture can stand for one entry of a search; the link then opens the whole search.
 */
import { resolveEmbed } from '@openmates/ui/src/services/embedResolver';
import { embedIdsOf, openEmbed, type EmbedReader } from '../card/result';
import { childIds } from '../pictures/results/fields';
import type { MadePicture } from '../chat/answerPicture';
import type { ThreadMessage } from '../chat/thread.svelte';

/** `pictured`: the embed that was named to the picture as standing in the words. Undefined when the picture was only made of words: there is no embed then, only the chat. */
export async function embedOf(made: MadePicture, pictured: string | undefined, answer: ThreadMessage, chatId: string): Promise<string | undefined> {
	const { from, picture, leaves } = made;
	// Drawn from the words of the answer that stand beside this embed: it does not show the embed. `leaves` is set where it does.
	if (!from || (from === pictured && !picture.url && !leaves)) return undefined;
	const named = embedIdsOf(answer);
	if (named.includes(from)) return from;
	const read: EmbedReader = async (id) => (await resolveEmbed(id, { chatId, localOnly: true })) ?? null;
	for (const id of named) {
		const embed = await openEmbed(id, read);
		if (embed && childIds(embed.content).includes(from)) return id;
	}
	return undefined;
}
