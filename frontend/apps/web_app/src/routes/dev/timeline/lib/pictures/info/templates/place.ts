/** One place with the facts that are stored about it. */
import { isContent, number, text, type Content } from '../../results/fields';
import { defineTemplate, type Filled } from '../template';
import type { Band, InfoBase } from '../types';

export interface PlaceInfo extends InfoBase {
	template: 'place';
	name: string;
	address?: string;
	emoji?: string;
	/** `checked`: true is confirmed, false is asked for but not confirmed, left out is a plain fact. */
	facts?: { text: string; note?: string; checked?: boolean }[];
	othersTitle?: string;
	others?: { name: string; address?: string; label?: string; value?: string }[];
}

/** The few words of its own that the picture adds (English like the prototype). */
const W = {
	rated: (stars: string, count: string): string => `${stars} from ${count} reviews`,
	openingHours: 'Opening hours',
	otherPlaces: 'Other places'
} as const;

/** How many results the large picture has room for. */
const MOST = 5;

/** Left out when there is nothing in it. */
const band = (all: Band[]): Band[] | undefined => (all.length ? all : undefined);

/** The opening hours as the place writes them, one line per day. Whether it is open now is not said: a picture stays. */
function openingDays(c: Content): string[] {
	const hours = c.opening_hours;
	const days = isContent(hours) ? (hours.weekdayDescriptions ?? hours.weekday_descriptions) : hours;
	// Stored as a list, or joined with "|".
	const list = typeof days === 'string' ? days.split('|') : days;
	return Array.isArray(list) ? list.filter((d): d is string => typeof d === 'string' && d.trim() !== '') : [];
}

function placeOf(found: Content[], locale?: string): Filled<PlaceInfo> | undefined {
	const nameOf = (c: Content) => text(c, 'displayName', 'name') || (isContent(c.displayName) ? text(c.displayName, 'text') : '');
	const addressOf = (c: Content) => text(c, 'formatted_address', 'formattedAddress', 'address') || undefined;
	const stars = (c: Content) => {
		const rating = number(c, 'rating');
		return rating ? `★ ${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(rating)}` : '';
	};
	const named = found.filter(nameOf).slice(0, MOST);
	const c = named[0];
	if (!c) return undefined;
	const count = number(c, 'user_rating_count', 'userRatingCount');
	const facts = [
		stars(c) && { text: count ? W.rated(stars(c), new Intl.NumberFormat(locale).format(count)) : stars(c) },
		text(c, 'phone_number') && { text: text(c, 'phone_number') }
	].filter((f): f is { text: string } => !!f);
	const days = openingDays(c);
	const others = named.slice(1).map((o) => ({ name: nameOf(o), address: addressOf(o), value: stars(o) || undefined }));
	if (!addressOf(c) && !facts.length && !others.length) return undefined;
	const picture: PlaceInfo = {
		template: 'place',
		name: nameOf(c),
		address: addressOf(c),
		facts,
		othersTitle: others.length ? W.otherPlaces : undefined,
		others,
		more: band(days.length ? [{ kind: 'list', title: W.openingHours, items: days.map((d) => ({ title: d })) }] : [])
	};
	return { picture, shown: named };
}

export default defineTemplate<PlaceInfo>({
	name: 'place',
	theme: { main: 'amber', contrast: 'brown', a: 'sand', b: 'leaf', c: 'night', d: 'sky' },
	results: ['maps:search', 'maps-place'],
	fill: placeOf
});
