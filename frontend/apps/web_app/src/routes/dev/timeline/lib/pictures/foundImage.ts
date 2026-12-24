/**
 * The image a result brings along: the picture of a found page, place, event or product. Only
 * addresses stored with the real result are used; the chooser loads them through the app's own image address.
 */

/** Fields the app's results keep their picture in, the largest version first. */
const FIELDS = [
	'thumbnail_original',
	'image_url',
	'image',
	'preview_image_url',
	'poster_url',
	'cover_url',
	'thumbnail_url',
	'thumbnail'
];
/** Lists of pictures; the server joins them with "|". */
const LISTS = ['image_urls', 'images'];

const isAddress = (value: unknown): value is string => typeof value === 'string' && /^https?:\/\/\S+$/.test(value.trim());

/** The stored address of the result's picture; undefined when it has none. */
export function imageAddress(content: Record<string, unknown>): string | undefined {
	const single = FIELDS.map((field) => content[field]).find(isAddress);
	if (single) return single.trim();
	for (const field of LISTS) {
		const value = content[field];
		const entries: unknown[] = typeof value === 'string' ? value.split('|') : Array.isArray(value) ? value : [];
		const first = entries.find(isAddress);
		if (first) return first.trim();
	}
	return undefined;
}

/** Where an outside picture is from, as stored with it; undefined for pictures without a source. */
export function imageSource(content: Record<string, unknown>): string | undefined {
	const { source, source_page_url: page } = content;
	if (!isAddress(page)) return undefined;
	return typeof source === 'string' && source.trim() ? source.trim() : new URL(page.trim()).hostname.replace(/^www\./, '');
}

/** An image that came with a result; one from outside names its source and the page it is on. */
export interface FoundImage {
	address: string;
	source?: string;
	page?: string;
}

/** The image a result brings along, with where it is from. The address still has to go through the image proxy. */
export function foundImage(content: Record<string, unknown>): FoundImage | undefined {
	const address = imageAddress(content);
	if (!address) return undefined;
	const source = imageSource(content);
	const page = content.source_page_url;
	return source && typeof page === 'string' ? { address, source, page: page.trim() } : { address };
}
