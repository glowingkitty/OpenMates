/**
 * The picture of a card in its full size, for the opened card. At a later visit the card shows a small
 * kept copy (cardPhoto.ts), which is blurred when it stands from side to side of the screen.
 */
import { createImageUrlOwner } from '@openmates/ui/src/components/embeds/images/imageEmbedCrypto';
import { resolveEmbedForOpen } from '@openmates/ui/src/services/embedResolver';
import { proxyImage } from '@openmates/ui/src/utils/imageProxy';
import { openEmbed } from '../card/result';
import type { CardPicture } from '../core/types';
import { imageAddress } from '../pictures/foundImage';
import { loadPicture } from '../pictures/real/realPicture';

/** Width a picture from the web is asked for, enough for a phone and a laptop's card. */
const WIDTH = 1200;

export interface SharpPicture {
	url: string;
	release: () => void;
}

/** Undefined when the card already shows the picture itself, or when it has no larger one. */
export async function sharpPicture(chatId: string, picture: CardPicture): Promise<SharpPicture | undefined> {
	if (!picture.embedId || !picture.url?.startsWith('data:')) return undefined;
	const embed = await openEmbed(picture.embedId, (id) => resolveEmbedForOpen(id, { chatId }));
	if (!embed) return undefined;
	const owner = createImageUrlOwner();
	const address = imageAddress(embed.content);
	const found = address && proxyImage(address, WIDTH);
	let url: string | undefined;
	let own = false;
	const release = (): void => {
		if (url && own) URL.revokeObjectURL(url);
		owner.destroy();
	};
	try {
		const loaded = (await loadPicture(embed, owner)) ?? (found ? { url: found, own: false } : undefined);
		if (loaded) {
			({ url, own } = loaded);
			const image = new Image();
			image.src = url;
			// Only a picture that can be drawn takes the place of the copy.
			await image.decode();
			return { url, release };
		}
	} catch (error) {
		release();
		throw error;
	}
	release();
	return undefined;
}
