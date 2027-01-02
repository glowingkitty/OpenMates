/**
 * The beginning of a message that a link brings along (`#new-message=Make%20a%20picture%20of%20`),
 * for example from the documentation. It is put into the empty text field of a new message for the
 * person to finish; it is never sent by itself and never takes the place of their own words.
 *
 * Anybody can make such a link, so only a plain sentence is taken: a link with any other sign is
 * refused as a whole. Without `@`, `/`, `<`, `#`, brackets or line breaks it can be no mention,
 * command, address, file or markup.
 */
import { replaceState } from '$app/navigation';
import { page } from '$app/state';
import { go, nav } from '../core/nav.svelte';
import { keepWords, wordsOf } from './drafts';
import { input } from './inputState.svelte';

const LINK = '#new-message=';
/** Longest beginning a link may bring, in characters. */
export const LINK_LENGTH = 200;
const SENTENCE = /^[\p{L}\p{M}\p{N} .,;:!?'"’‘“”„«»()…–—%&+€$-]+$/u;

export const linkDraft = $state({
	/** Read from the address and not yet looked at by the field; '' for a refused one. */
	waiting: undefined as string | undefined,
	/** Stands in the field of a new message, untouched. */
	shown: undefined as string | undefined
});

/** Undefined for another link, '' for words that are not taken. */
export function linkWords(hash: string): string | undefined {
	if (!hash.startsWith(LINK)) return undefined;
	let words: string;
	try {
		words = decodeURIComponent(hash.slice(LINK.length));
	} catch (error) {
		console.warn('[timeline/input] the words of a link cannot be read', error instanceof URIError);
		return '';
	}
	return words.length <= LINK_LENGTH && words.trim() && SENTENCE.test(words) ? words.trimStart() : '';
}

/** Opens the field of a new message for the words of the address. False when it holds none. */
export function readLink(hash: string): boolean {
	const words = linkWords(hash);
	if (words === undefined) return false;
	linkDraft.waiting = words;
	if (nav.view !== 'timeline' || nav.open) go({ view: 'timeline', open: null });
	nav.typing = true;
	return true;
}

/** The words that wait, once. They leave the address, so that a reload does not bring them back. */
export function takeLink(): string {
	const words = linkDraft.waiting ?? '';
	linkDraft.waiting = undefined;
	if (location.hash.startsWith(LINK)) replaceState(location.pathname + location.search, page.state);
	return words;
}

const plain = (text: string): string => text.replace(/\u00a0/g, ' ').replace(/\n$/, '');

/** Called with what is in the field: changed words are the person's own. */
export function stillFromLink(text: string): boolean {
	if (linkDraft.shown === undefined) return false;
	if (input.attachments.length === 0 && plain(text) === linkDraft.shown) return true;
	linkDraft.shown = undefined;
	return false;
}

/** A call starts instead: untouched words of a link go away, the person's own stay. */
export function dropLink(): void {
	if (linkDraft.shown === undefined) return;
	const kept = document.createElement('div');
	kept.textContent = linkDraft.shown;
	if (plain(wordsOf('').replace(/&nbsp;/g, ' ')) === kept.innerHTML) keepWords('', '');
	linkDraft.shown = undefined;
}
