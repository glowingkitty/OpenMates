/**
 * What was typed and not sent, kept for each place while the page is open: every card has its own
 * words and files, everything else (the timeline, projects) shares one field. Leaving a card puts
 * its words aside; opening it again brings them back. Nothing is stored on the device.
 */
import { nav } from '../core/nav.svelte';
import { dictation } from './dictation.svelte';
import { input, type Attachment } from './inputState.svelte';
import { typedSince } from './typedSince';

/**
 * Where typed words go: the id of the open card, or '' for everything else. The conversation opened
 * over a card is what the person has in front of them, so the words are for it.
 */
export const draftPlace = (): string => (nav.open?.kind === 'card' && !nav.drawer ? nav.open.id : '');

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

/** The text field while it is open; it can be opened and closed while a message is on its way. */
interface OpenField {
	place(): string;
	read(): string;
	write(html: string): void;
}
let field: OpenField | null = null;

/** Called by the text field when it opens; the returned function when it closes. */
export function fieldOpened(opened: OpenField): () => void {
	field = opened;
	return () => {
		if (field === opened) field = null;
	};
}

/** What the open field holds for this place; undefined when no field is open for it. */
export const readOpen = (place: string): string | undefined => (field?.place() === place ? field.read() : undefined);

/** Replaces the words of the open field of this place; nothing when it is not open. */
export function writeOpen(place: string, html: string): void {
	if (field?.place() === place) field.write(html);
}

/** True while the text field shows the words of this place. */
export const inField = (place: string): boolean => field?.place() === place;

/** What a message was made of, as it stood in the field. */
export interface Taken {
	html: string;
	files: string[];
}

/** After the message has left: its words and files leave the draft of its place. True when nothing is left of it. */
export function takeSent(place: string, sent: Taken): boolean {
	const there = place === current ? input.attachments : (files.get(place) ?? []);
	const gone = there.filter((a) => sent.files.includes(a.id));
	for (const a of gone) if (a.url) URL.revokeObjectURL(a.url);
	const others = there.filter((a) => !gone.includes(a));
	if (place === current) input.attachments = others;
	else if (others.length > 0) files.set(place, others);
	else files.delete(place);
	const open = inField(place) ? field : null;
	const rest = typedSince(sent.html, open ? open.read() : wordsOf(place));
	keepWords(place, rest);
	open?.write(rest);
	return rest === '';
}
