/**
 * The shape of decrypted card details (docs/plans/timeline-interface/wire-contract.md, section 1).
 *
 * The server shapes what it generates, but a stored value can also come from another device or
 * app version, so nothing reaches a card unchecked: a field of the wrong shape is left out and
 * named, the other fields stay. Unknown fields are ignored.
 */
import type { CardMeta, CardQuestion, DonePoint, ResultKind } from '../core/types';

/** Only version this reader understands; other versions are ignored. */
const CARD_META_VERSION = 1;

const KINDS: Record<ResultKind, true> = {
	image: true,
	video: true,
	web_page: true,
	chart: true,
	map: true,
	list: true,
	text: true,
	app: true
};
const ACTIONS: readonly unknown[] = [undefined, 'camera', 'file', 'answer'];

type Fields = Record<string, unknown>;
const isObject = (v: unknown): v is Fields =>
	typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

const isDoneMeans = (v: unknown): v is DonePoint[] =>
	Array.isArray(v) && v.every((p) => isObject(p) && isText(p.text) && typeof p.checked === 'boolean');

const isQuestion = (v: unknown): v is CardQuestion =>
	isObject(v) &&
	isText(v.heading) &&
	isText(v.text) &&
	(v.multiple === undefined || typeof v.multiple === 'boolean') &&
	Array.isArray(v.choices) &&
	v.choices.every((c) => isObject(c) && isText(c.id) && isText(c.label) && ACTIONS.includes(c.action));

const isPicture = (v: unknown): v is NonNullable<CardMeta['picture']> =>
	isObject(v) && isText(v.kind) && Object.hasOwn(KINDS, v.kind) && isText(v.embedId);

const isProgress = (v: unknown): v is NonNullable<CardMeta['progress']> =>
	isObject(v) &&
	typeof v.done === 'number' &&
	typeof v.total === 'number' &&
	v.total > 0 &&
	v.done >= 0 &&
	v.done <= v.total;

/** Card details that passed the check, and the names of the fields that were left out. */
export interface ParsedCardMeta {
	meta: CardMeta;
	dropped: string[];
}

/** Reads decrypted card details; `undefined` when they are not JSON or not a known version. */
export function parseCardMeta(plain: string): ParsedCardMeta | undefined {
	let value: unknown;
	try {
		value = JSON.parse(plain);
	} catch {
		return undefined; // the caller reports it, like an unknown version
	}
	if (!isObject(value) || value.v !== CARD_META_VERSION || typeof value.updatedAt !== 'number') {
		return undefined;
	}
	const fields = value;
	const dropped: string[] = [];
	function field<T>(name: string, fits: (v: unknown) => v is T): T | undefined {
		const v = fields[name];
		if (v === undefined || v === null) return undefined;
		if (fits(v)) return v;
		dropped.push(name);
		return undefined;
	}
	const meta: CardMeta = {
		v: CARD_META_VERSION,
		updatedAt: value.updatedAt,
		line: field('line', isText),
		doneMeans: field('doneMeans', isDoneMeans),
		question: field('question', isQuestion),
		picture: field('picture', isPicture),
		progress: field('progress', isProgress)
	};
	return { meta, dropped };
}
