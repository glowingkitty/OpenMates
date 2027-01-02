/**
 * Drawings of results that stand alone: a table, code, a letter, a recipe, a document, a journey.
 * Pure functions of the decoded result. What needs a parser of the app (table with formulas, code
 * header) is handed in already parsed, so nothing is parsed twice in two ways.
 */
import { amountOf, lasting } from './amounts';
import type { DrawnPicture } from '../../core/types';
import { sentences } from '../answer/words';
import { clock, day, isContent, journey, money, number, place, records, text, type Content } from './fields';
import { degrees } from './rows';

export type Drawing = Omit<DrawnPicture, 'tint'>;
type Rows = NonNullable<DrawnPicture['rows']>;

const rows = (list: string[][]): Rows => list.map((cells) => ({ cells }));

/** Rows a card can show; a larger table says how many more it has. */
const TABLE_ROWS = 5;

/** A table: column names, then the first rows, at most three columns wide. */
export function tableDrawing(title: string, headers: string[], body: string[][]): Drawing | undefined {
	const kept = headers.map((_, i) => i).filter((i) => headers[i] || body.some((r) => r[i])).slice(0, 3);
	const filled = body.map((r) => kept.map((i) => r[i] ?? '')).filter((r) => r.some(Boolean));
	if (kept.length === 0 || filled.length === 0) return undefined;
	return {
		layout: 'table',
		heading: title || undefined,
		rows: rows([kept.map((i) => headers[i]), ...filled.slice(0, TABLE_ROWS)]),
		...(filled.length > TABLE_ROWS ? { total: filled.length } : {})
	};
}

const IMPORT = /^\s*(?:import\b|from\s+\S+\s+import\b|#!|#include\b|using\b|package\b|["']use |\/\/|#(?!\w+\s*\{)|\/?\*)/;

/** The first lines that do something: imports and file comments at the top say little. */
export function codeDrawing(code: string, filename = ''): Drawing | undefined {
	const lines = code.replace(/\t/g, '  ').split('\n').map((l) => l.trimEnd());
	const filled = lines.findIndex((l) => l.trim());
	if (filled < 0) return undefined;
	const telling = lines.findIndex((l) => l.trim() && !IMPORT.test(l));
	const start = telling < 0 ? filled : telling;
	return { layout: 'code', heading: filename || undefined, code: lines.slice(start, start + 14).join('\n').trimEnd() };
}

export function mailDrawing(c: Content): Drawing | undefined {
	const subject = text(c, 'subject');
	const body = typeof c.content === 'string' ? c.content.split(/\n+/).map((l) => l.trim()).filter(Boolean) : [];
	if (!subject && body.length === 0) return undefined;
	const who = text(c, 'receiver');
	return { layout: 'mail', heading: subject || undefined, rows: [...(who ? [{ cells: [who], strong: true }] : []), ...rows(body.map((l) => [l]))] };
}

export function recipeDrawing(c: Content): Drawing | undefined {
	const heading = text(c, 'title');
	if (!heading) return undefined;
	const parts = records(c.ingredients).flatMap((i) => {
		const name = text(i, 'name');
		const amount = amountOf(text(i, 'amount') || number(i, 'amount'), text(i, 'unit'));
		return name ? [amount ? [name, amount] : [name]] : [];
	});
	const minutes = number(c, 'total_time_minutes');
	return { layout: 'recipe', heading, rows: rows(parts.length || !minutes ? parts : [[Object.values(lasting(minutes)).join(' ')]]) };
}

/** An app made of several files, by its name; the answer's words come from the caller. */
export function appDrawing(c: Content): Drawing | undefined {
	const heading = text(c, 'name', 'title');
	return heading ? { layout: 'app', heading } : undefined;
}

/** A stored document from its top: title, then headings (`strong`), paragraphs and points as they follow each other. */
export function documentDrawing(c: Content): Drawing | undefined {
	const blocks = isContent(c.docx_model) ? records(c.docx_model.blocks) : [];
	const words = (b: Content): string =>
		text(b, 'text') || records(b.runs).map((r) => (typeof r.text === 'string' ? r.text : '')).join('').trim();
	const first = blocks.find((b) => b.type === 'heading' && words(b));
	const heading = text(c, 'title') || (first ? words(first) : '');
	const body = blocks.flatMap((b): Rows => {
		if (b.type === 'list') return rows((Array.isArray(b.items) ? b.items : []).filter((i): i is string => typeof i === 'string' && !!i.trim()).map((i) => [`• ${i}`]));
		const said = words(b);
		// The title is not said a second time below itself.
		if (!said || said === heading) return [];
		return b.type === 'heading' ? [{ cells: [said], strong: true }] : b.type === 'paragraph' ? rows([[said]]) : [];
	});
	if (!heading && body.length === 0) return undefined;
	return { layout: 'document', heading: heading || undefined, rows: body };
}

interface Stop {
	name: string;
	time: string;
}

/** Every stop of one journey, from its stored parts; else its two ends. */
function stopsOf(c: Content): Stop[] {
	const legs = records(c.legs);
	const parts = records(c.segments).concat(records(legs[0]?.segments));
	for (let i = 0; text(c, `legs_0_segments_${i}_departure_station`); i++) {
		const at = (field: string) => c[`legs_0_segments_${i}_${field}`];
		parts.push({
			departure_station: at('departure_station'),
			departure_time: at('departure_time'),
			arrival_station: at('arrival_station'),
			arrival_time: at('arrival_time')
		});
	}
	const last = parts.at(-1);
	const stops = parts.map((p) => ({ name: text(p, 'departure_station'), time: clock(text(p, 'departure_time')) }));
	if (last) stops.push({ name: text(last, 'arrival_station'), time: clock(text(last, 'arrival_time')) });
	if (stops.length > 1 && stops.every((s) => s.name)) return stops;
	return [
		{ name: text(c, 'origin', 'legs_0_origin'), time: clock(text(c, 'departure', 'legs_0_departure')) },
		{ name: text(c, 'destination', 'legs_0_destination'), time: clock(text(c, 'arrival', 'legs_0_arrival')) }
	];
}

export function routeDrawing(c: Content, locale?: string): Drawing | undefined {
	const stops = stopsOf(c);
	if (stops.some((s) => !s.name)) return undefined;
	const price = money(number(c, 'total_price', 'price'), text(c, 'currency'), locale);
	const date = day(text(c, 'departure', 'legs_0_departure'), locale);
	return {
		layout: 'route',
		heading: [date, price].filter(Boolean).join(' · ') || journey(stops[0].name, stops[stops.length - 1].name),
		rows: rows(stops.map((s) => (s.time ? [place(s.name), s.time] : [place(s.name)])))
	};
}

/** A calculation: the result as a figure when it is short, else as the heading. */
export function calculationDrawing(c: Content): Drawing | undefined {
	const list = records(c.results);
	const result = (r: Content) => text(r, 'result', 'output') || String(number(r, 'result', 'output') ?? '');
	const label = (r: Content) => text(r, 'title') || text(r, 'expression', 'input');
	const filled = list.filter((r) => result(r));
	if (filled.length === 0) return undefined;
	const title = text(c, 'title');
	if (filled.length > 1)
		return { layout: 'results', heading: title || undefined, rows: rows(filled.map((r) => [label(r), result(r)].filter(Boolean))) };
	const [figure, name] = [result(filled[0]), title || label(filled[0])];
	return figure.length <= 14
		? { layout: 'number', figure, heading: name || undefined }
		: { layout: 'text', heading: figure, rows: name ? rows([[name]]) : undefined };
}

export function weatherDrawing(c: Content, locale?: string): Drawing | undefined {
	const figure = degrees(c);
	if (!figure) return undefined;
	const about = [text(c, 'location_name'), day(text(c, 'date'), locale)].filter(Boolean).join(', ');
	return { layout: 'number', figure, heading: about || undefined };
}

export function reminderDrawing(c: Content): Drawing | undefined {
	const heading = text(c, 'prompt', 'reminder_text');
	const when = text(c, 'trigger_at_formatted');
	return heading ? { layout: 'text', heading, rows: when ? rows([[when]]) : undefined } : undefined;
}

export function calendarDrawing(c: Content, locale?: string): Drawing | undefined {
	const main = isContent(c.primary_event) ? c.primary_event : c;
	const line = (e: Content): string[] => {
		const start = text(e, 'start', 'primary_event_start');
		return [clock(start) || day(start, locale), text(e, 'title')].filter(Boolean);
	};
	const heading = text(main, 'title', 'primary_event_title');
	const start = text(main, 'start', 'primary_event_start');
	if (!heading || !start) return undefined;
	const around = records(c.context_events).filter((e) => text(e, 'title'));
	return { layout: 'events', heading: day(start, locale), rows: [{ cells: line({ title: heading, start }), strong: true }, ...rows(around.map(line))] };
}

/** The centre of a mind map and the thoughts next to it. */
export function mindMapDrawing(c: Content): Drawing | undefined {
	const model = isContent(c.model) ? c.model : {};
	const nodes = new Map(records(model.nodes).map((n) => [text(n, 'id'), n]));
	const root = nodes.get(text(model, 'rootId'));
	const heading = text(c, 'title') || text(model, 'title') || (root ? text(root, 'label') : '');
	if (!heading) return undefined;
	const children = Array.isArray(root?.children) ? root.children : [];
	const labels = children.map((id) => text(nodes.get(String(id)) ?? {}, 'label')).filter(Boolean);
	return { layout: 'list', heading, rows: rows(labels.map((l) => [l])) };
}

/** A post or page of which only words are there. */
export function wordsDrawing(c: Content): Drawing | undefined {
	const heading = text(c, 'title', 'name', 'displayName', 'full_name', 'domain_unicode', 'domain_ascii');
	const said = sentences(text(c, 'description', 'body', 'formattedAddress', 'address', 'company'));
	if (!heading && said.length === 0) return undefined;
	return heading
		? { layout: 'text', heading, rows: said.length ? rows(said.map((s) => [s])) : undefined }
		: { layout: 'quote', heading: said[0] };
}
