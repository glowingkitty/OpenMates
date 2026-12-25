/**
 * The template picture of one answer, made from what it found: flights, videos, a recipe, a place,
 * a timetable. Everything is read through the given reader, nothing is searched again. What the
 * answer names comes first, so the picture shows the flight the words speak of and not the first
 * one of the list. An answer that made something itself has that as its picture; callers ask here
 * only for the others.
 */
import { embedsNewestFirst, openEmbed, type AnswerMessage, type EmbedReader, type OpenedEmbed } from '../../card/result';
import { withNames } from '../../data/hiddenNames';
import { infoOf } from '../info/fromResults';
import { TEMPLATES } from '../info/registry';
import type { InfoPicture } from '../info/types';
import { childIds } from './fields';

/** Entries of a search in which the results are looked for that the answer names by their short name. */
const LOOKED = 24;
/** `[!](embed:short-name)`, as an answer names a result. */
const NAMED = /\]\(embed:([^)\s]+)\)/g;
/** Entries of one search that are opened: enough for the fullest template, besides those the answer names. */
const MOST = 8;
const SEARCH = 'app:';
const DATES = 'app:events:search';
/** What an answer made itself is its picture, not what it found on the way. */
const MAKES = /^app:\w+:(generate|create)/;

const known = new Set(TEMPLATES.flatMap((template) => template.results ?? []));

export async function infoOfAnswer(
	message: AnswerMessage,
	read: EmbedReader,
	names: (text: string) => string = (text) => text,
	locale?: string
): Promise<InfoPicture | undefined> {
	const searches: { embed: OpenedEmbed; ids: string[] }[] = [];
	const named: OpenedEmbed[] = [];
	for await (const { embed } of embedsNewestFirst([message], read)) {
		if (MAKES.test(embed.key)) return undefined;
		if (!embed.key.startsWith(SEARCH)) named.unshift(embed);
		else if (known.has(embed.key.slice(SEARCH.length))) searches.push({ embed, ids: childIds(embed.content) });
	}
	// The short names are known to the app only once the results were read; the results carry them too.
	const short = [...message.content.matchAll(NAMED)].map((m) => decodeURIComponent(m[1]));
	const mention = ({ content }: OpenedEmbed): number => short.indexOf(String(content.embed_ref ?? ''));
	if (short.some((name) => !named.some((embed) => embed.content.embed_ref === name))) {
		const there = new Set(named.map((embed) => embed.embedId));
		const ids = searches.flatMap((search) => search.ids.slice(0, LOOKED)).filter((id) => !there.has(id));
		const opened = await Promise.all([...new Set(ids)].map((id) => openEmbed(id, read)));
		named.push(...opened.filter((one) => one !== null).filter((one) => mention(one) >= 0));
		named.sort((a, b) => mention(a) - mention(b));
	}
	const entry = ({ embedId, content }: OpenedEmbed) => ({ id: embedId, content: withNames(content, names) });

	/** The search with the result that is named first comes before the others; else the newest one. */
	const place = (ids: string[]): number => {
		const at = named.findIndex((embed) => ids.includes(embed.embedId));
		return at < 0 ? named.length : at;
	};
	for (const { embed, ids } of searches.sort((a, b) => place(a.ids) - place(b.ids))) {
		const first = named.filter((one) => ids.includes(one.embedId));
		// Dates stand in the order of time: one the answer does not speak of would stand between the others.
		const alone = first.length > 0 && embed.key === DATES;
		const others = alone ? [] : ids.filter((id) => !first.some((one) => one.embedId === id)).slice(0, MOST);
		const opened = await Promise.all(others.map((id) => openEmbed(id, read)));
		const results = [...first, ...opened.filter((one) => one !== null)].map(entry);
		const info = infoOf({ kind: embed.key.slice(SEARCH.length), id: embed.embedId, total: ids.length, results }, locale);
		if (info) return info;
	}
	for (const kind of new Set(named.map((embed) => embed.key))) {
		const info = known.has(kind) && infoOf({ kind, results: named.filter((embed) => embed.key === kind).map(entry) }, locale);
		if (info) return info;
	}
	return undefined;
}
