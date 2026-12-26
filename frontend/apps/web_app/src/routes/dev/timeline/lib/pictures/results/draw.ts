/**
 * Chooses the drawing for one result and shortens its words for the renderer. Pure: the opened
 * child results and the app's table and code parsers are handed in (resultPicture.ts does that).
 */
import type { DrawnPicture } from '../../core/types';
import { plain } from '../answer/blocks';
import { shorten, withoutLoneQuote } from '../answer/words';
import { isContent, journey, records, text, type Content } from './fields';
import { DATED, lineOf } from './rows';
import {
	appDrawing,
	calculationDrawing,
	calendarDrawing,
	codeDrawing,
	documentDrawing,
	mailDrawing,
	mindMapDrawing,
	recipeDrawing,
	reminderDrawing,
	routeDrawing,
	tableDrawing,
	weatherDrawing,
	wordsDrawing,
	type Drawing
} from './single';

const HEADING = 60;
const CELL = 38;
const MAX_ROWS = 6;
/** Letters of a paragraph on a page or in an email; the card ends before them. */
const PARAGRAPH = 260;
/** A document and an email stand there as they were written, with the full stop at the end of a paragraph. */
const paragraph = (text: string): string => (text.trim().length <= PARAGRAPH ? text.trim() : shorten(text, PARAGRAPH));
const PAPER: ReadonlySet<string> = new Set(['mail', 'document']);

export interface Parsers {
	/** The app's sheet parser, with calculated formulas. */
	sheet: (c: Content) => { title: string; headers: string[]; rows: string[][] };
	/** The app's code parser, which takes a "language:path" first line off. */
	code: (c: Content) => { code: string; filename: string };
}

type Single = (c: Content, parse: Parsers, locale?: string) => Drawing | undefined;

const sheet: Single = (c, parse) => {
	const t = parse.sheet(c);
	return tableDrawing(t.title, t.headers, t.rows);
};
const code: Single = (c, parse) => {
	const file = parse.code(c);
	return codeDrawing(file.code, file.filename);
};
const flight: Single = (c, _parse, locale) => routeDrawing(c, locale);

const SINGLE: Record<string, Single> = {
	'sheets-sheet': sheet,
	'code-code': code,
	'code-application': appDrawing,
	'mail-email': mailDrawing,
	'nutrition-recipe': recipeDrawing,
	'docs-doc': documentDrawing,
	'travel-connection': flight,
	'app:travel:get_flight': flight,
	'app:math:calculate': calculationDrawing,
	'weather-day': (c, _parse, locale) => weatherDrawing(c, locale),
	'app:reminder:set-reminder': reminderDrawing,
	'calendar-event': (c, _parse, locale) => calendarDrawing(c, locale),
	'mindmaps-mindmap': mindMapDrawing,
	'web-website': wordsDrawing,
	'news-article': wordsDrawing,
	'events-event': wordsDrawing,
	'maps-place': wordsDrawing,
	'travel-stay': wordsDrawing,
	'shopping-product': wordsDrawing,
	'home-listing': wordsDrawing,
	'health-appointment': wordsDrawing,
	'jobs-job-result': wordsDrawing,
	'social-media-post': wordsDrawing,
	'code-repo': wordsDrawing,
	'hosting-domain': wordsDrawing
};

/** Skills that act or read for the answer; their record is not a result of the chat. */
const NO_RESULT = /^app:(?:openmates|projects|plans|web:(?:read|browse)|pdf|calendar:list-calendars|reminder:cancel-reminder)(?::|$)/;

function searchDrawing(skill: string, c: Content, children: Content[], locale?: string): Drawing | undefined {
	const found = children.length ? children : records(c.results).concat(records(c.preview_results));
	// Grouped results ({ id, results: [...] }) hold the real ones one level deeper.
	const flat = found.flatMap((r) => (Array.isArray(r.results) ? records(r.results) : [r]));
	const line = lineOf(skill);
	const lines = flat.map((r) => line(r, locale)).filter((l): l is string[] => l !== null);
	if (lines.length === 0) return undefined;
	const [first] = flat;
	const trip = journey(text(first, 'origin', 'legs_0_origin'), text(first, 'destination', 'legs_0_destination'));
	const forecast = skill === 'weather:forecast';
	const where = (isContent(c.location) ? text(c.location, 'name') : text(c, 'location_name')) || (forecast ? text(first, 'location_name') || text(c, 'location') : '');
	// The search for one day is the same picture as the day itself: which of both a card finds first differs from visit to visit.
	if (forecast && flat.length === 1) return weatherDrawing({ ...first, location_name: text(first, 'location_name') || where }, locale);
	const dated = DATED.has(skill);
	return {
		layout: dated ? 'events' : 'results',
		// What was looked up for a forecast is no name of it: "Berlin weather forecast from … through …".
		heading: trip || where || (forecast ? '' : text(c, 'query', 'search_query', 'title')) || undefined,
		rows: lines.map((l, i) => (i === 0 && !dated ? { cells: l, strong: true } : { cells: l }))
	};
}

/** Stars, brackets and underscores of these belong to a sum or a file name, not to written text. */
const VERBATIM = new Set(['app:math:calculate', 'code-code']);

/** Results are often stored with links and stress as markdown; a card shows only the words. */
const words = (raw: string): string => withoutLoneQuote(plain(raw)) || (/^https?:\/\/\S+$/.test(raw) ? raw : '');

/** A record of something done or read; what it holds is no result of the answer. */
export const isRecord = (key: string): boolean => NO_RESULT.test(key);

/** The drawing of a result, or undefined when it holds nothing that can be read. */
export function draw(
	result: { key: string; content: Content },
	children: Content[],
	tint: string,
	parse: Parsers,
	locale?: string
): DrawnPicture | undefined {
	const { key, content } = result;
	if (isRecord(key)) return undefined;
	const drawing = SINGLE[key]
		? SINGLE[key](content, parse, locale)
		: key.startsWith('app:')
			? searchDrawing(key.slice(4), content, children, locale)
			: undefined;
	if (!drawing) return undefined;
	const said = VERBATIM.has(key) ? (raw: string) => raw : words;
	const cell = PAPER.has(drawing.layout) ? paragraph : (text: string) => shorten(text, CELL);
	return {
		...drawing,
		heading: drawing.heading ? shorten(said(drawing.heading), HEADING) : undefined,
		rows: drawing.rows?.slice(0, MAX_ROWS).map((r) => ({ ...r, cells: r.cells.map((raw) => cell(said(raw))) })),
		tint
	};
}
