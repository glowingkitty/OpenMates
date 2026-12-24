/**
 * What was typed and not sent, kept for each place while the page is open: every card has its own
 * words and files, everything else (the timeline, projects) shares one field. Leaving a card puts
 * its words aside; opening it again brings them back. Nothing is stored on the device.
 */
import { nav } from '../core/nav.svelte';
import { dictation } from './dictation.svelte';
import { clearAttachments, input, type Attachment } from './inputState.svelte';

/** Where typed words go: the id of the open card, or '' for the one conversation. */
export const draftPlace = (): string => (nav.open?.kind === 'card' ? nav.open.id : '');

const words = new Map<string, string>();
const files = new Map<string, Attachment[]>();
/** The place whose files are in the field now. */
let current = draftPlace();

/** Words that are being dictated go along to the new place, so nobody's sentence is cut in two. */
export const goesAlong = (): boolean => dictation.active;

/** Puts the files of the place that was left aside and brings back those of the new one. */
export function moveFiles(): void {
	const next = draftPlace();
	if (next === current) return;
	const waiting = files.get(next) ?? [];
	files.delete(next);
	if (goesAlong()) input.attachments = [...waiting, ...input.attachments];
	else {
		// The strokes belong to the screen that was left; what stays in the draft is the finished picture.
		const left = input.attachments.map((a) => ({ ...a, fromDrawing: false }));
		if (left.length > 0) files.set(current, left);
		input.attachments = waiting;
	}
	current = next;
}

export const wordsOf = (place: string): string => words.get(place) ?? '';

export function keepWords(place: string, html: string): void {
	if (html) words.set(place, html);
	else words.delete(place);
}

/** After sending: nothing of that place's draft is left, also when another card is open by now. */
export function clearDraft(place: string): void {
	words.delete(place);
	if (place === current) return clearAttachments();
	for (const a of files.get(place) ?? []) if (a.url) URL.revokeObjectURL(a.url);
	files.delete(place);
}
