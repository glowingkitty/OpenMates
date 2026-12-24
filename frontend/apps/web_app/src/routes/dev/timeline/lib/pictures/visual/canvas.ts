/**
 * Helpers of the approved picture templates (design source: docs/design-concepts/timeline-2026-12,
 * `tpl.js`): text that fits its box, colour moods, and the photo or symbol of a subject.
 * Every value from outside passes `escapeHtml` or a number check here.
 */
export type Mood = { name: string; bg: string; ink: string; st: string; so: string; on: string };
/** A still photo that the app itself fetched and redrew. Never comes from a model. */
export type Photo = { url: string; source?: string; page?: string };
type TextOptions = { b?: number; c?: string; lh?: number; a?: 'left' | 'center' | 'right'; lines?: number };

const SMALLEST = 26;
const LETTER = 0.585;
export const EMOJI_FONT = "'Noto Color Emoji','Apple Color Emoji',sans-serif";

export const escapeHtml = (text: string): string =>
	text.replace(/[&<>"']/g, (letter) => `&#${letter.charCodeAt(0)};`);

/** Width of a text in average letters. */
export const wide = (text: string): number =>
	[...text].reduce((sum, letter) => sum + (
		/[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(letter) ? 1.75
			: /[.,:;'’|!iIlj ]/.test(letter) ? 0.55
				: /[mwMW%@]/.test(letter) ? 1.45
					: /[A-Z0-9]/.test(letter) ? 1.1 : 1), 0);

/** The largest size at which the text fits into `width` on `lines` lines. */
export function fit(text: string, max: number, width: number, lines = 1): number {
	const longest = Math.max(...text.split(/\s+/).map(wide), 0.5);
	const whole = Math.max(wide(text), 0.5);
	const all = lines > 1 ? (width * lines * 0.9) / (whole * LETTER) : width / (whole * LETTER);
	return Math.round(Math.max(SMALLEST, Math.min(max, width / (longest * LETTER), all)));
}

/** Shortens a text that does not fit even at the smallest size. */
export function shorten(text: string, width: number, lines = 1): string {
	const room = (width * lines * (lines > 1 ? 0.9 : 1)) / (SMALLEST * LETTER);
	if (wide(text) <= room) return text;
	let kept = '';
	for (const letter of text) {
		if (wide(`${kept}${letter}…`) > room) break;
		kept += letter;
	}
	return `${kept.trimEnd()}…`;
}

export function label(text: string, x: number, y: number, width: number, size: number, o: TextOptions = {}): string {
	const lines = o.lines ?? 1;
	const shown = shorten(text, width, lines);
	return `<div style="position:absolute;left:${x}px;top:${y}px;width:${width}px;font-size:${fit(shown, size, width, lines)}px;`
		+ `font-weight:${o.b ?? 500};line-height:${o.lh ?? 1.12};letter-spacing:${size > 80 ? '-.04em' : '-.005em'};`
		+ `text-align:${o.a ?? 'left'};color:${o.c ?? 'inherit'};${o.lines ? 'overflow-wrap:anywhere' : 'white-space:nowrap'}">${escapeHtml(shown)}</div>`;
}

/** The first place of `mark` in colour. Marks first and escapes the parts, never the other way round. */
export function marked(text: string, mark: string | undefined, style: string): string {
	const at = mark ? text.indexOf(mark) : -1;
	if (!mark || at < 0) return escapeHtml(text);
	return `${escapeHtml(text.slice(0, at))}<span style="${style}">${escapeHtml(mark)}</span>${escapeHtml(text.slice(at + mark.length))}`;
}

/** background, ink, strong, soft, on strong */
export const MOODS: readonly Mood[] = [
	{ name: 'sand', bg: '#efe3cf', ink: '#2b2118', st: '#8a3b1c', so: '#dcc9a8', on: '#fff' },
	{ name: 'sky', bg: '#dfe7fb', ink: '#141c38', st: '#3553c4', so: '#bccbf5', on: '#fff' },
	{ name: 'leaf', bg: '#dcefe2', ink: '#0f2e1f', st: '#187a48', so: '#b4dcc3', on: '#fff' },
	{ name: 'sun', bg: '#ffd77a', ink: '#40280c', st: '#b14a00', so: '#ffbf3d', on: '#fff' },
	{ name: 'night', bg: '#2f2a6b', ink: '#ffffff', st: '#ffb86b', so: '#4a4496', on: '#2f2a6b' },
	{ name: 'coral', bg: '#ffd9cc', ink: '#45140b', st: '#c23a18', so: '#ffb9a3', on: '#fff' },
	{ name: 'sea', bg: '#12343b', ink: '#f2fbfa', st: '#7fe0c8', so: '#1f4f58', on: '#0d2a30' }
];

/** Same seed, same colours on every device. `avoid` names the moods of the neighbouring cards. */
export function moodFor(seed: string, allowed: readonly number[], avoid: readonly string[] = []): Mood {
	let hash = 0;
	for (const letter of seed) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
	const free = allowed.filter((index) => !avoid.includes(MOODS[index].name));
	const from = free.length ? free : allowed;
	return MOODS[from[hash % from.length]];
}

export const svg = (body: string): string =>
	`<svg width="1000" height="625" viewBox="0 0 1000 625" style="position:absolute;inset:0" aria-hidden="true">${body}</svg>`;

const PHOTO_URL = /^(data:image\/(jpeg|webp|png);base64,[A-Za-z0-9+/]+={0,2}|blob:[A-Za-z0-9:/.-]+)$/;

/** The photo if the app has one, else the symbol. */
export function subject(
	symbol: string, photo: Photo | undefined, mood: Mood,
	x: number, y: number, w: number, h: number, radius = 0
): string {
	const box = `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;border-radius:${radius}px;overflow:hidden;`;
	if (photo && PHOTO_URL.test(photo.url)) {
		return `<div data-photo style="${box}background:url('${photo.url}') center/cover"></div>`
			+ (photo.source ? `<span style="position:absolute;left:${x + 20}px;top:${y + h - 62}px;background:#000a;color:#fff;border-radius:14px;padding:5px 14px;font-size:26px">${escapeHtml(shorten(photo.source, w - 70))}</span>` : '');
	}
	return `<div style="${box}background:${mood.so};display:grid;place-items:center;font-size:${Math.min(w, h) * 0.56}px;line-height:1;font-weight:700;color:${mood.st}">`
		+ `<span style="font-family:${EMOJI_FONT}">${escapeHtml(symbol)}</span></div>`;
}
