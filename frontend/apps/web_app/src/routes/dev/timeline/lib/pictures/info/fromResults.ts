/**
 * The picture of results that are stored on the device already: no model and no request.
 * Only what a result says is used; what it does not say is left out, and a result without the
 * parts a template needs gives no picture. Pure functions of the decoded results.
 */
import type { Content } from '../results/fields';
import { TEMPLATES } from './registry';
import type { InfoPicture } from './types';

/** What a search found, or one single result. */
export interface Found {
	/** `app:skill` of a search, or the registry name of a single result. */
	kind: string;
	/** Id of the search; left out for a single result. */
	id?: string;
	/** How many results the search has in all, when not all of them are given here. */
	total?: number;
	/** The results, those named in the answer first. */
	results: { id: string; content: Content }[];
}

/** The picture of what was found, or undefined when no template can be filled with it. */
export function infoOf({ kind, id, total, results }: Found, locale?: string): InfoPicture | undefined {
	const template = TEMPLATES.find((one) => one.results?.includes(kind));
	/** Each with its own id, so that an entry of the large picture can open it. */
	const contents = results.map((result) => ({ ...result.content, embed_id: result.id }));
	const filled = template?.fill?.(contents, locale);
	if (!filled) return undefined;
	const shown = results.filter((_, i) => filled.shown.includes(contents[i])).map((result) => ({ id: result.id }));
	const all = shown.length === Math.max(total ?? 0, results.length);
	const search = id ? [all ? { id } : { id, part: true as const }] : [];
	return { ...filled.picture, shows: [...search, ...shown] };
}
