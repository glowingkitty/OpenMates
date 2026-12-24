/**
 * The picture of an answer: checked data in, a finished drawing out. Synchronous and without network
 * or chance, so the same answer looks the same on every device.
 *
 * The result is HTML with escaped values and no script, for a canvas of 1000 x 625. Show it only
 * through the sandboxed frame the app uses for drawn answers. Data that does not fit its template
 * becomes the simplest one, `fact`; without even that the result is null and the caller takes its
 * next source. Never half a picture.
 */
import { moodFor, type Photo } from './canvas';
import { readPictureData, type PictureData } from './schema';
import * as templates from './templates';

export type AnswerPictureInput = {
	/** The data as the server stored it: an object or its JSON text. */
	picture: unknown;
	/** Chooses the colours, e.g. the chat id. */
	seed: string;
	/** Colour moods of the neighbouring cards. */
	avoid?: readonly string[];
	/** A still photo from a stored search result, already fetched and redrawn by the app (`data:` or `blob:`). */
	photo?: Photo;
};
export type AnswerPicture = { html: string; alt: string; mood: string; template: string };

type Draw = (data: never, scene: templates.Scene) => templates.Drawn | null;
/** Each template with the colour moods that suit it. */
const TEMPLATES: Record<string, { draw: Draw; moods: readonly number[] }> = {
	date: { draw: templates.date, moods: [0, 1, 2, 5] },
	scale: { draw: templates.scale, moods: [1, 2, 3, 4, 6] },
	three: { draw: templates.three, moods: [0, 1, 2, 3, 5] },
	yesno: { draw: templates.yesno, moods: [0] },
	clocks: { draw: templates.clocks, moods: [0] },
	steps: { draw: templates.steps, moods: [0, 2, 5, 3] },
	flow: { draw: templates.flow, moods: [0] },
	versus: { draw: templates.versus, moods: [0] },
	phrase: { draw: templates.phrase, moods: [0] },
	sum: { draw: templates.sum, moods: [1, 2, 4, 6] },
	day: { draw: templates.day, moods: [1, 3, 4, 6] },
	rank: { draw: templates.rank, moods: [0, 1, 2, 3, 5] },
	fact: { draw: templates.fact, moods: [0, 1, 2, 3, 4, 5, 6] }
};

/** Which fields of a damaged picture still make a true `fact`: lead, answer, addition. */
const SIMPLER: Record<string, readonly [string?, string?, string?]> = {
	date: ['day', 'year', 'place'],
	scale: [undefined, 'note'],
	yesno: ['why', 'answer', 'action'],
	steps: ['time', 'title'],
	flow: [undefined, 'title'],
	day: [undefined, 'word', 'line'],
	fact: ['lead', 'fact', 'line']
};

export function renderAnswerPicture(input: AnswerPictureInput): AnswerPicture | null {
	const value = typeof input.picture === 'string' ? parse(input.picture) : input.picture;
	const data = readPictureData(value);
	return (data && draw(data, input)) ?? drawFact(value, input);
}

function draw(data: PictureData, input: AnswerPictureInput): AnswerPicture | null {
	const template = TEMPLATES[data.template];
	if (!template) return null;
	const mood = moodFor(`${input.seed}:${data.template}`, template.moods, input.avoid);
	let drawn: templates.Drawn | null;
	try {
		drawn = template.draw(data as never, { mood, lang: data.lang, photo: input.photo });
	} catch (error) {
		// A mistake in one template must not leave the answer without a picture.
		console.error('[answerVisual] template failed', data.template, error instanceof Error ? error.name : 'unknown');
		return null;
	}
	if (!drawn) return null;
	const m = drawn.mood ?? mood;
	return {
		alt: describe(drawn.html), mood: m.name, template: data.template,
		html: `<div class="omv" style="position:relative;width:1000px;height:625px;overflow:hidden;background:${m.bg};color:${m.ink};font-family:'Lexend Deca',system-ui,sans-serif">${drawn.html}</div>`
	};
}

/** The last form: short texts of the damaged data that already are the answer. */
function drawFact(value: unknown, input: AnswerPictureInput): AnswerPicture | null {
	if (typeof value !== 'object' || value === null) return null;
	const record = value as Record<string, unknown>;
	let [lead, fact, line] = (SIMPLER[String(record.template)] ?? []).map((key) => key && record[key]);
	const lang = typeof record.lang === 'string' ? record.lang : 'en';
	if (record.template === 'phrase') [lead, fact, line] = phraseAsFact(record);
	const read = (texts: Record<string, unknown>) => readPictureData({
		template: 'fact', lang, ...Object.fromEntries(Object.entries(texts).filter(([, text]) => text !== undefined))
	});
	const short = (text: unknown, most: number) =>
		typeof text === 'string' && text.trim() && [...text].length <= most ? text : undefined;
	const simple = read({ fact, line: short(line, 90), lead: short(lead, 40), emoji: record.emoji })
		?? read({ fact, line: short(line, 90), lead: short(lead, 40) });
	return simple && draw(simple, input);
}

/** A phrase whose parts do not fit side by side: the whole sentence, and below it how it sounds. A very long one stands below its meaning. */
function phraseAsFact(record: Record<string, unknown>): unknown[] {
	const parts = readPictureData(record)?.parts as { o: string; s: string }[] | undefined;
	if (!parts) return [undefined, record.title];
	const sentence = parts.map((part) => part.o).join(' ');
	return [...sentence].length > 64 ? [undefined, record.title, sentence] : [record.title, sentence, parts.map((part) => part.s).join(' ')];
}

/** What a screen reader says: exactly the words in the picture. */
function describe(html: string): string {
	return html.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '\n')
		.replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
		.split('\n').map((part) => part.trim()).filter((part) => /[\p{L}\p{N}]/u.test(part)).join(', ');
}

function parse(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null; // cut or damaged data is the same as no data: the caller takes the next source
	}
}
