/**
 * One place as the pages show it (drawings l20 and l21). Whether it is open right now is never said:
 * the stored hours are words of the provider, and the clock at the place is not stored. Pure; a
 * place without a name gives nothing.
 */
import { isContent, number, text, type Content } from '../pictures/results/fields';

export interface PlaceLook {
	title: string;
	address: string;
	at?: { lat: number; lon: number };
	/** "4.7"; '' when it is not known. */
	rating: string;
	reviews?: number;
	/** "350 m", from where the person searched. */
	distance: string;
	/** "Coffee shop". */
	kind: string;
	description: string;
	/** A line for each day, as the place writes it. */
	hours: string[];
	phone: string;
	website: string;
	/** Who the facts come from, with the address of the place there. */
	origin: string;
	originHref: string;
	/** Opens it on a map in a new tab. */
	href: string;
	image: string;
}

const list = (value: unknown): string[] => {
	const all = typeof value === 'string' ? value.split('|') : Array.isArray(value) ? value : [];
	return all.filter((one): one is string => typeof one === 'string' && one.trim() !== '').map((one) => one.trim());
};

/** Stored as a list of days, inside the provider's own record, or flattened by the server. */
function hoursOf(c: Content): string[] {
	const hours = c.opening_hours;
	if (!isContent(hours)) return list(hours ?? c.opening_hours_weekdayDescriptions ?? c.opening_hours_weekday_descriptions);
	return list(hours.weekdayDescriptions ?? hours.weekday_descriptions);
}

function pointOf(c: Content): PlaceLook['at'] {
	const inner = [c.coordinates, c.location].filter(isContent);
	const read = (...keys: string[]): number | undefined =>
		inner.map((one) => number(one, ...keys)).find((n) => n !== undefined) ?? number(c, ...keys.map((k) => `location_${k}`), ...keys);
	const [lat, lon] = [read('latitude', 'lat'), read('longitude', 'lon', 'lng')];
	if (lat === undefined || lon === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
	return { lat, lon };
}

function away(metres: number | undefined, locale?: string): string {
	if (metres === undefined || metres < 0) return '';
	if (metres < 1000) return `${Math.round(metres)} m`;
	return `${new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(metres / 1000)} km`;
}

/** "coffee_shop" as people write it. */
const inWords = (kind: string): string => {
	const words = kind.replace(/[_-]+/g, ' ').trim();
	return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The same addresses as in the current app's view. */
function mapAddress(c: Content, at: PlaceLook['at'], address: string): string {
	const id = text(c, 'placeId', 'place_id');
	if (id && text(c, 'provider') !== 'Geoapify' && !id.startsWith('geoapify:')) return `https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(id)}`;
	const where = at ? `${at.lat},${at.lon}` : encodeURIComponent(address);
	return where && `https://www.google.com/maps/search/?api=1&query=${where}`;
}

export function placeOf(c: Content, locale?: string): PlaceLook | null {
	const title = text(c, 'displayName', 'display_name', 'name') || (isContent(c.displayName) ? text(c.displayName, 'text') : '');
	if (!title) return null;
	const at = pointOf(c);
	const address = text(c, 'formatted_address', 'formattedAddress', 'address');
	const rating = number(c, 'rating');
	const website = text(c, 'website_uri', 'websiteUri');
	return {
		title,
		address,
		at,
		rating: rating ? new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(rating) : '',
		reviews: number(c, 'user_rating_count', 'userRatingCount'),
		distance: away(number(c, 'distance_meters', 'distanceMeters'), locale),
		kind: inWords(text(c, 'placeType', 'place_type', 'category') || (list(c.types)[0] ?? '')),
		description: text(c, 'description'),
		hours: hoursOf(c),
		phone: text(c, 'phone_number'),
		website: /^https?:\/\//i.test(website) && URL.canParse(website) ? website : '',
		origin: text(c, 'data_source', 'dataSource'),
		originHref: at ? `https://www.openstreetmap.org/?mlat=${at.lat}&mlon=${at.lon}&zoom=15` : '',
		href: mapAddress(c, at, address),
		image: text(c, 'image_url', 'imageUrl', 'photo_url')
	};
}
