/**
 * The small copy of a photo or web page picture that a card shows from its first moment on at the
 * next visit. It is redrawn at the card's size from the picture that is on the card already, so
 * nothing is loaded for it and nothing hidden in the file (place, camera) comes along. A picture
 * this browser does not let be redrawn has no copy and is loaded like at the first visit.
 */
import { getApiEndpoint } from '@openmates/ui/src/config/api';

/** Longest copy, as text. */
export const MAX_COPY = 120_000;
/** Longest side of a card's picture area that a copy is made for, in device pixels. */
const MAX_SIDE = 800;
/** A copy is at most this much longer than wide, or wider than high; the card shows less of it. */
const MAX_RATIO = 2;
const QUALITIES = [0.8, 0.55];

/** Safari's engine writes no WebP and answers with PNG, which is only small enough when it has to be see-through. */
function written(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D, quality: number): string {
	const url = canvas.toDataURL('image/webp', quality);
	if (url.startsWith('data:image/webp')) return url;
	const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
	for (let at = 3; at < data.length; at += 4) if (data[at] < 255) return url;
	return canvas.toDataURL('image/jpeg', quality);
}

/** `width` and `height`: the card's picture area in device pixels; `top`: the card shows the picture from its top. */
export async function copyOf(url: string, width: number, height: number, top: boolean): Promise<string | undefined> {
	const file = await (await fetch(url)).blob();
	const image = new Image();
	// Browsers refuse to redraw a written page unless its address carries all of it.
	image.src = file.type.startsWith('image/svg') ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(await file.text())}` : url;
	await image.decode();
	const w = Math.min(image.naturalWidth, image.naturalHeight * MAX_RATIO);
	const h = Math.min(image.naturalHeight, image.naturalWidth * MAX_RATIO);
	if (!w || !h || !width || !height) return undefined;
	const shrink = Math.min(1, MAX_SIDE / Math.max(width, height));
	const scale = Math.min(1, Math.max((width * shrink) / w, (height * shrink) / h));
	const canvas = document.createElement('canvas');
	canvas.width = Math.max(1, Math.round(w * scale));
	canvas.height = Math.max(1, Math.round(h * scale));
	const context = canvas.getContext('2d');
	if (!context) return undefined;
	context.drawImage(image, (image.naturalWidth - w) / 2, top ? 0 : (image.naturalHeight - h) / 2, w, h, 0, 0, canvas.width, canvas.height);
	try {
		return QUALITIES.map((quality) => written(canvas, context, quality)).find((copy) => copy.length <= MAX_COPY);
	} catch (error) {
		if (error instanceof DOMException && error.name === 'SecurityError') return undefined;
		throw error;
	}
}

/** Whether the server still has the photo's own small record; undefined when it cannot be asked. */
export async function photoThere(chatId: string, embedId: string): Promise<boolean | undefined> {
	const path = `/v1/embeds/chats/${encodeURIComponent(chatId)}/embeds/${encodeURIComponent(embedId.replace(/^embed:/, ''))}`;
	try {
		const response = await fetch(getApiEndpoint(path), { credentials: 'include' });
		return response.ok ? true : response.status === 404 ? false : undefined;
	} catch (error) {
		console.warn('[timeline] Whether a photo is still there could not be asked', error);
		return undefined;
	}
}
