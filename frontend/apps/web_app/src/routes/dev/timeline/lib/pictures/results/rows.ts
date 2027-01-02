/**
 * One line per result of a search, by the kind of result: a train is its times and its price, a
 * recipe its name and minutes, a source its title. Pure functions of the decoded result; a result
 * without a name gives no line.
 */
import { lasting } from './amounts';
import { clock, day, money, number, text, type Content } from './fields';

/** Cells of one line, or null when the result has nothing to say. */
type Line = (c: Content, locale?: string) => string[] | null;

const line = (name: string, detail = ''): string[] | null => (name ? (detail ? [name, detail] : [name]) : null);

const price = (c: Content, locale?: string): string =>
	money(number(c, 'total_price', 'price', 'fare_amount'), text(c, 'currency', 'fare_currency'), locale);

const connection: Line = (c, locale) => {
	const from = clock(text(c, 'departure', 'legs_0_departure'));
	const to = clock(text(c, 'arrival', 'legs_0_arrival'));
	return line(from && to ? `${from} – ${to}` : '', price(c, locale));
};

const stay: Line = (c, locale) => {
	const night = number(c, 'extracted_rate_per_night', 'extracted_total_rate');
	const stored = text(c, 'rate_per_night', 'total_rate');
	return line(text(c, 'name', 'hotel_name'), money(night, text(c, 'currency'), locale) || stored || price(c, locale));
};

const product: Line = (c, locale) => {
	const amount = number(c, 'price_amount', 'price_eur', 'price');
	const currency = text(c, 'currency', 'currency_symbol') || (number(c, 'price_eur') === undefined ? '' : 'EUR');
	// A price stored as text with its currency ("12,99 €") is shown as it is.
	return line(text(c, 'title', 'name'), money(amount, currency, locale) || text(c, 'price_eur', 'price'));
};

const event: Line = (c, locale) => {
	const title = text(c, 'title', 'name');
	const date = day(text(c, 'date_start', 'start_date', 'dateTime', 'date'), locale);
	return title ? (date ? [date, title] : [title]) : null;
};

const appointment: Line = (c, locale) => {
	const name = text(c, 'name', 'doctor_name', 'title');
	const slot = text(c, 'slot_datetime', 'date');
	const when = [day(slot, locale), clock(slot)].filter(Boolean).join(' ');
	return name ? (when ? [when, name] : [name]) : null;
};

const rated: Line = (c) => {
	const rating = number(c, 'rating', 'overall_rating');
	return line(text(c, 'displayName', 'name', 'title'), rating ? `★ ${rating}` : '');
};

const recipe: Line = (c) => {
	const minutes = number(c, 'total_time_minutes');
	return line(text(c, 'title'), minutes ? Object.values(lasting(minutes)).join(' ') : '');
};

export const degrees = (c: Content): string => {
	const [low, high] = [number(c, 'temperature_min_c'), number(c, 'temperature_max_c')];
	return [low, high].flatMap((t) => (t === undefined ? [] : [`${Math.round(t)}°`])).join(' – ');
};

const weather: Line = (c, locale) => {
	const date = day(text(c, 'date'), locale);
	const values = degrees(c);
	return date && values ? [date, values] : null;
};

const mail: Line = (c) => line(text(c, 'subject'), text(c, 'from', 'receiver'));
const listing: Line = (c, locale) => line(text(c, 'title', 'address'), text(c, 'price_label') || price(c, locale));
const repo: Line = (c) => {
	const stars = number(c, 'stars');
	return line(text(c, 'full_name').split('/').at(-1) ?? '', stars ? `★ ${stars}` : '');
};
const post: Line = (c) => line(text(c, 'title', 'body'), text(c, 'author'));
const job: Line = (c) => line(text(c, 'title'), text(c, 'company'));
const domain: Line = (c) => line(text(c, 'domain_unicode', 'domain_ascii', 'domain'));
/** The address of a site ("example.org") says little on a card and takes the room of the title. */
const unlessSite = (words: string): string => (/^[\w-]+(\.[\w-]+)+$/.test(words) ? '' : words);
const named: Line = (c) => line(text(c, 'title', 'name', 'display_name', 'full_name'), unlessSite(text(c, 'provider', 'source')));
const source: Line = (c) => line(text(c, 'title', 'name'));

/** Results whose lines start with their date. */
export const DATED = new Set(['events:search', 'health:search_appointments', 'weather:forecast']);

/** `app:skill` of a search -> its line. Searches not listed show the plain names of their results. */
const LINES: Record<string, Line> = {
	'travel:search_connections': connection,
	'travel:search_stays': stay,
	'shopping:search_products': product,
	'events:search': event,
	'health:search_appointments': appointment,
	'maps:search': rated,
	'fitness:search_locations': rated,
	'nutrition:search_recipes': recipe,
	'weather:forecast': weather,
	'mail:search': mail,
	'home:search': listing,
	'code:search_repos': repo,
	'social_media:search': post,
	'social_media:get-posts': post,
	'jobs:search': job,
	'hosting:search_domains': domain,
	'web:search': source,
	'news:search': source
};

export const lineOf = (skill: string): Line => LINES[skill] ?? named;
