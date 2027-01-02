/**
 * Which result of the opened chat its "..." (or a long press, a right click) was used on, and which
 * actions the current app offers for it. The menu itself is the app's own, drawn by AppEvents.svelte.
 */
import type { EmbedNodeAttributes } from '@openmates/ui/src/message_parsing/types';

export interface Result {
	/** Id of the stored embed, or its short name in the words when only that is known. */
	embedId: string;
	/** Type name the message states for it; empty when only the stored result knows. */
	type: string;
	appId: string;
	skillId: string;
	attrs: Partial<EmbedNodeAttributes> & Record<string, unknown>;
	messageId: string;
	x: number;
	y: number;
}

/** What ReadOnlyMessage says about the pressed result. */
export interface ResultPress {
	node: { type: { name: string }; attrs: Record<string, unknown> };
	dom: Element | null;
	rect: { left: number; top: number; width: number; height: number };
	x?: number;
	y?: number;
}

export const resultMenu = $state<{ open: Result | null }>({ open: null });

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const plainId = (value: unknown): string => text(value).replace(/^embed:/, '');

/** Undefined when the press was not on a stored result. A focus mode has a menu of its own. */
export function resultOf(press: ResultPress, messageId: string): Result | undefined {
	const { node, dom, rect } = press;
	const attrs = node.attrs ?? {};
	const stated = text(attrs.type);
	if (!dom || stated === 'focus-mode-activation' || dom.getAttribute('data-embed-type') === 'focus-mode-activation') return undefined;
	const ref = text(attrs.contentRef);
	const own = ref.startsWith('embed:') ? plainId(ref) : '';
	const shown = plainId(dom.getAttribute('data-embed-id'));
	// A group is one node with many results: only the page says which of them was pressed.
	const embedId = (stated.endsWith('-group') ? shown || own : own || shown) || plainId(attrs.embedId) || plainId(attrs.embedRef);
	if (!embedId) return undefined;
	const type = stated.replace(/-group$/, '');
	const appId = dom.getAttribute('data-app-id') || text(attrs.app_id) || text(attrs.appId) || type.split('-')[0];
	return {
		embedId,
		type: type === 'code' || type === 'code-block' ? 'code-code' : type,
		appId: appId === 'website' ? 'web' : appId === 'image' ? 'images' : appId,
		skillId: dom.getAttribute('data-skill-id') || text(attrs.skill_id),
		attrs,
		messageId,
		x: press.x ?? rect.left + rect.width / 2,
		y: press.y ?? rect.top + rect.height / 2
	};
}

/** As in the current app, without an entry that would do nothing there: a found picture has no file of its own. */
export function mayDownload(result: Result): boolean {
	if (result.appId === 'images') return result.skillId !== 'search';
	return ['code', 'docs', 'sheets'].includes(result.appId) || (result.appId === 'videos' && result.skillId === 'get_transcript');
}

const SAVEABLE = new Set([
	'events/event',
	'home/listing',
	'travel/connection',
	'travel/search_stays',
	'travel/stay',
	'health/appointment',
	'slides/template'
]);
export const maySave = (result: Result): boolean => SAVEABLE.has(`${result.appId}/${result.skillId}`);

export function openResultMenu(press: ResultPress, messageId: string): void {
	resultMenu.open = resultOf(press, messageId) ?? null;
}

export function closeResultMenu(): void {
	resultMenu.open = null;
}
