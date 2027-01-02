/**
 * The pictures a person sent, however their message carries them. Most are stored files named as an
 * image. Older messages carry a drawing (SVG) as its own code, name a stored picture by another type,
 * or name a code file that holds a drawing. All of them are shown the same way (ChatPicture.svelte),
 * never as the preview of a file. What an embed really is, is read from it on this device.
 */
import { svgImageSource } from '@openmates/ui/src/utils/svgImage';
import { pictureOfEmbed } from '../card/result';
import { picturesOf, withoutEmbeds, writtenEmbeds } from './words';

const FENCE = /```[^\n`]*\n([\s\S]*?)\n```/g;

/** Drawings written into a message as code: the address of each, by its block. */
export function drawingsIn(markdown: string): Map<string, string> {
	const found = new Map<string, string>();
	for (const [block, code] of markdown.matchAll(FENCE)) {
		const address = svgImageSource(code);
		if (address) found.set(block, address);
	}
	return found;
}

export interface Sent {
	/** Embed ids, and addresses of drawings that are no embeds. */
	pictures: string[];
	/** The message without them. */
	words: string;
}

export class SentPictures {
	/** Whether an embed named by another type is a picture; missing while it is not known. */
	#is = $state.raw<Readonly<Record<string, boolean>>>({});

	/** Looks at every embed of these messages that is not known as a picture or as something else. */
	look(messages: string[], chatId: string | undefined, current: () => boolean): void {
		const open = new Set(messages.flatMap(writtenEmbeds).filter((id) => !this.#is[id]));
		for (const id of open)
			pictureOfEmbed(id, chatId).then(
				(found) => current() && this.#tell(id, !!found),
				(error: unknown) => {
					// It is a picture, or it could not be read: ChatPicture tries again and says so.
					console.error('[timeline/chat] a file of a message could not be read', error);
					if (current()) this.#tell(id, false);
				}
			);
	}

	#tell(id: string, picture: boolean): void {
		if (this.#is[id] !== picture) this.#is = { ...this.#is, [id]: picture };
	}

	of(markdown: string): Sent {
		const drawings = drawingsIn(markdown);
		const other = writtenEmbeds(markdown);
		// Until it is known what a file is, its place stays empty: an old preview must not flash up.
		const words = [...drawings.keys()].reduce((text, block) => text.replace(block, () => ''), withoutEmbeds(markdown, other.filter((id) => this.#is[id] !== false)));
		return { pictures: [...new Set([...picturesOf(markdown), ...other.filter((id) => this.#is[id]), ...drawings.values()])], words };
	}
}
