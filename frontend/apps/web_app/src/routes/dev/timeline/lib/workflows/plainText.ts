/**
 * Texts of a workflow as a person would write them. People and the assistant put references to
 * earlier steps, templates and whole pieces of program text into titles, questions and messages;
 * on the screen stands what they mean, never the curly brackets. Pure functions without imports.
 */

/** Settings nobody would say aloud. */
const TECHNICAL = /^(time_?zone|tz|lang(uage)?s?|locale|country(_code)?|units?|formats?|providers?|currency|sort(_by)?|order|mode)$/;
/** A number, date or address of the machine ("2026-12-25T07:00", "best_match") instead of words. */
const CODE = /^(\d[\d\W]*(T[\d:.]+Z?)?|[a-z0-9]+(_[a-z0-9]+)+)$/;

/**
 * "rain summary" from "steps.forecast.rain_summary", "$nodes.forecast.output.rain_summary" or
 * "clock.now | plus_days: 1"; "search news" where all that a step brings is meant.
 */
export const nameOf = (path: string): string =>
	(path.split('|')[0].trim().split('.').filter((part) => !/^(output|\d+)$/.test(part)).at(-1) ?? '').replace(/^\$/, '').replace(/[_-]+/g, ' ');

/** A reference whose end is missing: its last part may be half a word, so the part before it is named. */
function cutName(path: string): string {
	const parts = path.replace(/\.+$/, '').split('.');
	const whole = parts.length > 1 ? parts.slice(0, -1) : parts;
	return whole.length === 1 && /^(\$.*|steps|trigger|clock)$/.test(whole[0]) ? '' : nameOf(whole.join('.'));
}

/** Where the object or list that starts at `from` ends; -1 when its end is missing. */
function endOfData(text: string, from: number): number {
	let depth = 0;
	let quoted = false;
	for (let i = from; i < text.length; i++) {
		const c = text[i];
		if (quoted) {
			if (c === '\\') i++;
			else if (c === '"') quoted = false;
		} else if (c === '"') quoted = true;
		else if (c === '{' || c === '[') depth++;
		else if ((c === '}' || c === ']') && --depth === 0) return i + 1;
	}
	return -1;
}

/** The words in settings or results written as program text (`{"query": "jazz"}`), also cut off. */
function withoutData(text: string): string {
	let out = '';
	let rest = text;
	for (;;) {
		const start = rest.search(/\{\s*"[^"]*"\s*:|\[\s*(\{\s*"|")/);
		if (start < 0) return out + rest;
		out += rest.slice(0, start);
		const end = endOfData(rest, start);
		const piece = end < 0 ? rest.slice(start) : rest.slice(start, end);
		rest = end < 0 ? '' : rest.slice(end);
		out += [...new Set(wordsOfData(piece))].join(', ');
	}
}

function wordsOfData(piece: string): string[] {
	try {
		return words(JSON.parse(piece));
	} catch {
		// Not complete: every pair of a name and a text that is still there.
		return [...piece.matchAll(/"([^"]+)"\s*:\s*"([^"]*)/g)].flatMap(([, key, value]) => words(value, key));
	}
}

/**
 * The text as a person would write it: a reference to an earlier step is the name of what it
 * brings, program text is the words in it, and no curly bracket is left. Lines stay lines.
 */
export const plain = (text: string): string =>
	withoutData(text.replace(/\{\{(.*?)\}\}/gs, (_, path: string) => nameOf(path)))
		.replace(/\{\{\s*([$\w.-]+)\s*(\|[^{}]*)?(\}|…)?\s*$/, (_, path: string, filter?: string, end?: string) =>
			filter || end === '}' ? nameOf(path) : cutName(path)
		)
		.replace(/\$(nodes|items)(\.[\w-]+)+/g, nameOf)
		.replace(/^\s*trigger(\.[\w-]+)+\s*$/, nameOf)
		.replace(/\$?\{\s*([$\w-]+(?:\.[\w-]+)*)\s*\}/g, (_, path: string) => nameOf(path))
		.replace(/[{}]/g, '')
		.trim();

/** The same in one line. */
export const spoken = (text: string): string => plain(text).replace(/\s+/g, ' ');

/** Every text a person would have entered, in the order of the settings. `entries` may leave settings out. */
export function words(value: unknown, key = '', entries: (value: object) => [string, unknown][] = Object.entries): string[] {
	if (TECHNICAL.test(key)) return [];
	if (typeof value === 'string') {
		const text = spoken(value);
		return text && !CODE.test(value.trim()) ? [text] : [];
	}
	if (Array.isArray(value)) return value.flatMap((entry) => words(entry, key, entries));
	if (typeof value !== 'object' || value === null) return [];
	return entries(value).flatMap(([name, entry]) => words(entry, name, entries));
}
