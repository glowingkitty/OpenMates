/**
 * What one found or made thing shows below its step: a title, a line of details, and its own
 * picture (the page's image, the video's still, the photo). Without a picture the icon of the page
 * or the channel stands on a coloured ground; nothing is drawn or made up. Addresses are the stored
 * ones and still have to go through the image proxy. Pure, so that every kind can be tested.
 */
import { foundImage } from '../pictures/foundImage';
import { number, text, type Content } from '../pictures/results/fields';
import { DATED, lineOf } from '../pictures/results/rows';
import { S } from './stepStrings';

export type FoundLook = 'picture' | 'video' | 'thing';

export interface StepFound {
	/** Undefined for results that are stored inside their call; they open with it. */
	embedId?: string;
	/** Kind of the embed as stored, needed to open it. */
	type?: string;
	look: FoundLook;
	title: string;
	detail: string;
	/** Stored address of its own picture. */
	image?: string;
	/** Stored address of the icon of the page or the channel. */
	icon?: string;
	/** Address of the page, whose icon can be asked for when none is stored. */
	page?: string;
	/** Length of a video, "4:12". */
	length?: string;
	upright: boolean;
}

const siteOf = (address: string): string => {
	if (!/^https?:\/\//.test(address) || !URL.canParse(address)) return '';
	return new URL(address).hostname.replace(/^www\./, '');
};

const nested = (content: Content, field: string, key: string): string => {
	const inner = content[field];
	return typeof inner === 'object' && inner !== null ? text(inner as Content, key) : '';
};

function lengthOf(content: Content): string {
	const stored = text(content, 'duration_formatted', 'duration');
	if (/^\d+(:\d\d)+$/.test(stored)) return stored;
	const seconds = number(content, 'duration_seconds');
	if (seconds === undefined || seconds <= 0) return '';
	const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60];
	const two = (n: number): string => String(n).padStart(2, '0');
	return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** Details of a connection: how long, how many changes, the price. */
function connectionDetail(content: Content, price: string): string {
	const stops = number(content, 'stops');
	const changes = stops === undefined ? '' : stops === 0 ? S.direct : S.changes(stops);
	return [text(content, 'duration'), changes, price].filter(Boolean).join(', ');
}

/** `app`/`skill`: the call that found it; null when the stored result has no name to show. */
export function foundOf(app: string, skill: string, content: Content, locale?: string): Omit<StepFound, 'embedId' | 'type'> | null {
	const key = `${app}:${skill}`;
	const cells = lineOf(key)(content, locale);
	const [title, second = ''] = cells && DATED.has(key) && cells.length > 1 ? [cells[1], cells[0]] : (cells ?? ['']);
	const page = text(content, 'url', 'source_page_url', 'link');
	const site = siteOf(page);
	const image = foundImage(content)?.address ?? (nested(content, 'thumbnail', 'original') || nested(content, 'thumbnail', 'src') || undefined);
	const look: FoundLook = app === 'videos' ? 'video' : app === 'images' ? 'picture' : 'thing';
	if (!title && !(look === 'picture' && image)) return null;
	const width = number(content, 'width');
	const height = number(content, 'height');
	const channel = text(content, 'channel_thumbnail', 'channelThumbnail', 'meta_url_profile_image');
	const icon = (look === 'video' ? channel : '') || text(content, 'favicon_url', 'favicon', 'meta_url_favicon') || nested(content, 'meta_url', 'favicon');
	return {
		look,
		title: title || site,
		detail: key === 'travel:search_connections' ? connectionDetail(content, second) : second || text(content, 'channel_name', 'channelTitle') || site,
		image,
		icon: icon || undefined,
		page: site ? page : undefined,
		length: look === 'video' ? lengthOf(content) || undefined : undefined,
		upright: /\/shorts\//.test(page) || (width !== undefined && height !== undefined && height > width)
	};
}
