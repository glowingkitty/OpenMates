/**
 * The picture above one answer, made from that answer alone: what it made itself (pictures/made.ts), as
 * its real picture or drawn; else what it found: the picture of a template, its real visual, an image
 * its result brings along or that result drawn; else its words drawn. The same steps in the same
 * order as for the card on the timeline (data/cardPictures.svelte.ts), with the same loaders; the
 * card looks at the whole chat, this never at a question or another message.
 */
import { createImageUrlOwner } from '@openmates/ui/src/components/embeds/images/imageEmbedCrypto';
import { resolveEmbed, resolveEmbedForOpen } from '@openmates/ui/src/services/embedResolver';
import { MAX_WIDTH_PREVIEW_THUMBNAIL, proxyImage } from '@openmates/ui/src/utils/imageProxy';
import { embedsNewestFirst, isVisual, openEmbed, wordsOf, type EmbedReader, type OpenedEmbed } from '../card/result';
import type { CardPicture, DrawnPicture } from '../core/types';
import { isAgentAnswer } from '../data/agentAnswer';
import { queued } from '../data/chatContent';
import { answerPicture } from '../pictures/answer/answerPicture';
import { imageAddress, imageSource } from '../pictures/foundImage';
import { APP, isMade, madeFirst, withWords } from '../pictures/made';
import { loadPicture } from '../pictures/real/realPicture';
import { childIds } from '../pictures/results/fields';
import { infoOfAnswer } from '../pictures/results/infoOfAnswer';
import { resultPicture } from '../pictures/results/resultPicture';
import type { ThreadMessage } from './thread.svelte';
import { onlyWords } from './onlyWords';
import { storedPictureOf } from './storedPicture';
import { writtenEmbeds } from './words';

/** Entries of a result that are searched for an image, as for the card. */
const FOUND = 6;

export interface MadePicture {
	picture: CardPicture & { source?: string };
	/** The embed it was made from; undefined for the answer's words. */
	from?: string;
	/** What a tap opens: the page, map or chart of the answer, or the result it was made from. The picture may still be drawn. */
	opens?: string;
	/** A result of the answer's words that this picture stands for: it is not shown there a second time. */
	leaves?: string;
	/** The picture stored for this very answer (the card's own): it counts as a real picture, also when it is drawn of words. */
	stored?: true;
	/** Something could not be read yet; another look may find a better one. */
	missing: boolean;
	release: () => void;
}

const says = (p: DrawnPicture | undefined): p is DrawnPicture => !!p && !!(p.heading || p.rows?.length || p.figure || p.code);

/** Two pictures look the same, so one does not have to be put over the other. */
export function sameLook(a: CardPicture | undefined, b: CardPicture | undefined): boolean {
	if (!a || !b) return false;
	if (a.url || b.url) return !!a.embedId && a.embedId === b.embedId && !!a.url === !!b.url;
	const look = (p: CardPicture): string =>
		JSON.stringify([p.drawn?.info, p.drawn?.layout, p.drawn?.heading, p.drawn?.figure, p.drawn?.code, p.drawn?.rows]);
	return look(a) === look(b);
}

async function drawable(url: string): Promise<boolean> {
	const image = new Image();
	image.src = url;
	try {
		await image.decode();
		return true;
	} catch {
		// The browser does not tell the reason; the caller goes on with the next kind of picture.
		return false;
	}
}

/**
 * `pictured`: a page, map or chart of this answer that is left out of its words. Any other one
 * that stands in the words already is not shown a second time above them. `names` puts back what was
 * hidden from the AI, for this screen only.
 */
export async function pictureOfAnswer(
	message: ThreadMessage,
	from: { chatId: string; tint: string; title: string; pictured: string | undefined; names: (text: string) => string },
	signal: AbortSignal
): Promise<MadePicture | undefined> {
	const { chatId, tint, title, pictured, names } = from;
	let missing = false;
	const read: EmbedReader = async (id) => {
		const embed =
			(await resolveEmbed(id, { chatId, localOnly: true })) ??
			(await queued(() => resolveEmbedForOpen(id, { chatId }), signal)) ??
			null;
		missing ||= !embed || embed.status === 'processing';
		return embed;
	};

	const inWords = writtenEmbeds(message.content).filter((id) => id !== pictured);
	const load = async (embed: OpenedEmbed, source: string): Promise<MadePicture | undefined> => {
		const owner = createImageUrlOwner();
		const address = imageAddress(embed.content);
		try {
			const loaded = await queued(async () => {
				const real = await loadPicture(embed, owner);
				if (real) return real;
				const url = address && proxyImage(address, MAX_WIDTH_PREVIEW_THUMBNAIL);
				return url ? { url, own: false } : undefined;
			}, signal);
			const release = (): void => {
				if (loaded?.own) URL.revokeObjectURL(loaded.url);
				owner.destroy();
			};
			if (loaded && !signal.aborted && (await drawable(loaded.url))) {
				const name = imageSource(embed.content);
				const picture = { kind: embed.kind, embedId: embed.embedId, url: loaded.url, ...(name ? { source: name } : {}) };
				return { picture, from: source, missing: false, release };
			}
			release();
		} catch (error) {
			owner.destroy();
			missing = true;
			console.warn(`[timeline/chat] the picture of an answer did not load (${embed.kind})`, error);
		}
		return undefined;
	};

	/** A mail, document, table, ... of the words is only this picture now, so a tap opens it. */
	const standsFor = (made: MadePicture): MadePicture => {
		const leaves = made.from && !onlyWords(made.picture) && writtenEmbeds(message.content).includes(made.from) ? made.from : undefined;
		return leaves ? { ...made, leaves, opens: leaves } : made;
	};
	// What the answer found, as the picture of a template. What it made itself goes before that.
	const embeds: OpenedEmbed[] = [];
	for await (const { embed } of embedsNewestFirst([message], read)) embeds.push(embed);
	// An agent on the person's own computer writes its picture itself: that one goes before a command it names.
	if (!embeds.some(isMade) || isAgentAnswer(message.id)) {
		const stored = await storedPictureOf(chatId, message.id, tint);
		if (signal.aborted) return undefined;
		if (stored) return stored;
	}
	const info = !embeds.some(isMade) && writtenEmbeds(message.content).length === 0 ? await infoOfAnswer(message, read, names) : undefined;
	if (signal.aborted) return undefined;
	if (info) return { picture: { kind: 'text', drawn: { layout: 'results', info, tint } }, from: info.shows?.[0]?.id, missing: missing, release: () => {} };
	let result: OpenedEmbed | undefined;
	for (const embed of madeFirst(embeds)) {
		if (signal.aborted) return undefined;
		// The newest thing it made stands for the answer, also when it has to be drawn.
		if (result && isMade(result)) break;
		if (!isVisual(embed)) {
			const shot = embed.key === APP ? await load(embed, embed.embedId) : undefined;
			if (shot) return standsFor(shot);
			result ??= embed;
			continue;
		}
		if (inWords.includes(embed.embedId)) continue;
		const real = await load(embed, embed.embedId);
		if (real) return embed.kind === 'image' ? real : { ...real, opens: embed.embedId };
		// A document whose first page did not load can still be drawn from its words.
		if (embed.kind === 'text') result ??= embed;
	}
	if (result && !isMade(result)) {
		const entries = [result];
		for (const id of childIds(result.content).slice(0, FOUND)) {
			const child = await openEmbed(id, read);
			if (child) entries.push(child);
		}
		for (const embed of entries) {
			const found = !signal.aborted && imageAddress(embed.content) ? await load(embed, result.embedId) : undefined;
			if (found) return standsFor(found);
		}
	}
	if (signal.aborted) return undefined;
	const release = (): void => {};
	const made = result && (await resultPicture(result, tint, read, names));
	if (says(made)) {
		// The picture of an app is stored once its preview has run; until then the place is looked at again.
		const app = result?.key === APP;
		const drawn = withWords(made, wordsOf(names(message.content)));
		return standsFor({ picture: { kind: app ? 'app' : 'text', drawn }, from: result?.embedId, opens: pictured, missing: missing || app, release });
	}
	const words = answerPicture(wordsOf(names(message.content)), tint);
	// An answer of nothing but a file has no words; its place then has the name of the chat.
	const drawn: DrawnPicture = says(words) ? words : { layout: 'text', heading: title, tint };
	return { picture: { kind: 'text', drawn }, from: pictured, opens: pictured, missing, release };
}
