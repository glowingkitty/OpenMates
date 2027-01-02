/**
 * Reads single values out of a decoded result: text, numbers, prices, dates and times as the app
 * stores them. The server flattens nested results ("venue_city", "legs_0_origin") and joins lists
 * with "|", older results keep them nested; both are read. A value that is missing or has another
 * form gives '' or undefined, never a made-up one.
 */
export type Content = Record<string, unknown>;

export const isContent = (v: unknown): v is Content => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The first of `keys` that holds text, on one line. */
export function text(c: Content, ...keys: string[]): string {
	for (const key of keys) {
		const value = c[key];
		if (typeof value === 'string' && value.trim()) return value.replace(/\s+/g, ' ').trim();
	}
	return '';
}

/** The first of `keys` that holds a number, also one stored as text ("189.00"). */
export function number(c: Content, ...keys: string[]): number | undefined {
	for (const key of keys) {
		const value = c[key];
		const parsed = typeof value === 'string' && value.trim() ? Number(value) : value;
		if (typeof parsed === 'number' && Number.isFinite(parsed)) return parsed;
	}
	return undefined;
}

/** Records of a list field; entries of another form are left out. */
export const records = (value: unknown): Content[] => (Array.isArray(value) ? value.filter(isContent) : []);

/** Child ids of a search, stored as a list or joined with "|". */
export function childIds(c: Content): string[] {
	const ids = c.embed_ids;
	const list = typeof ids === 'string' ? ids.split('|') : Array.isArray(ids) ? ids : [];
	return list.filter((id): id is string => typeof id === 'string' && id.trim() !== '');
}

/** "39 €", "8.98 €" in the reader's notation; only with a currency, a bare number says nothing. */
export function money(amount: number | undefined, currency: string, locale?: string): string {
	if (amount === undefined || !currency) return '';
	if (!/^[A-Z]{3}$/.test(currency)) return `${amount} ${currency}`;
	return new Intl.NumberFormat(locale, {
		style: 'currency',
		currency,
		minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
		maximumFractionDigits: Number.isInteger(amount) ? 0 : 2
	}).format(amount);
}

const DAY = /^(\d{4})-(\d\d)-(\d\d)/;
const CLOCK = /^\d{4}-\d\d-\d\d[T ](\d\d:\d\d)/;

/** "15 Mar" as written in the result: the day at the place itself, not in the reader's time zone. */
export function day(iso: string, locale?: string): string {
	const m = DAY.exec(iso);
	if (!m) return '';
	const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
	if (Number.isNaN(date.getTime())) return '';
	return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(date);
}

/** "08:53" as written in the result: the clock at the place itself. */
export const clock = (iso: string): string => CLOCK.exec(iso)?.[1] ?? '';

/** "Munich (MUC)" -> "Munich". */
export const place = (name: string): string => name.replace(/\s*\([A-Z0-9]{2,5}\)$/, '');

/** "Hamburg → Copenhagen"; '' unless both ends are known. */
export const journey = (from: string, to: string): string => (from && to ? `${place(from)} → ${place(to)}` : '');
