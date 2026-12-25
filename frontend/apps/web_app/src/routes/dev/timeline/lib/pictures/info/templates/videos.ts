/** The video to watch first, and the others. */
import { text, type Content } from '../../results/fields';
import { defineTemplate, type Filled } from '../template';
import type { InfoBase } from '../types';

export interface VideosInfo extends InfoBase {
	template: 'videos';
	label?: string;
	/** `length` is "6:30" or "12", `unit` what it counts. */
	first: { id?: string; title: string; by?: string; length?: string; unit?: string; note?: string };
	othersTitle?: string;
	others?: { id?: string; title: string; by?: string; length?: string; unit?: string }[];
}

/** The few words of its own that the picture adds (English like the prototype). */
const W = {
	minutes: 'minutes',
	hours: 'hours',
	moreVideos: 'More videos'
} as const;

/** How many results the large picture has room for. */
const MOST = 5;

/** "PT1H2M3S" -> "1:02:03", "4:05". */
export function lengthOf(iso: string): string {
	const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso);
	if (!m || !(m[1] || m[2] || m[3])) return '';
	const [h, min, s] = [Number(m[1] ?? 0), Number(m[2] ?? 0), Number(m[3] ?? 0)];
	const two = (n: number) => String(n).padStart(2, '0');
	return h ? `${h}:${two(min)}:${two(s)}` : `${min}:${two(s)}`;
}

function videosOf(found: Content[]): Filled<VideosInfo> | undefined {
	const named = found.filter((c) => text(c, 'title')).slice(0, MOST);
	const all = named
		.map((c) => {
			const length = lengthOf(text(c, 'duration'));
			return {
				id: text(c, 'embed_id') || undefined,
				title: text(c, 'title'),
				by: text(c, 'channelTitle', 'channel_title', 'channel') || undefined,
				length: length || undefined,
				unit: length ? (length.split(':').length === 3 ? W.hours : W.minutes) : undefined
			};
		});
	const [first, ...others] = all;
	if (!first) return undefined;
	return { picture: { template: 'videos', first, othersTitle: others.length ? W.moreVideos : undefined, others }, shown: named };
}

export default defineTemplate<VideosInfo>({
	name: 'videos',
	theme: { main: 'night', contrast: 'amber', a: 'sky', b: 'leaf', c: 'rose', d: 'sun' },
	results: ['videos:search', 'videos-video'],
	fill: videosOf
});
