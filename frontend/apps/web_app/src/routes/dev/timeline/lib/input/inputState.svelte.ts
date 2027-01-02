/**
 * State of the input area shared by the three buttons, the text field and whoever needs to
 * know about them (the card screen hides its button row while typing; scrollers shrink the
 * bar). The text field itself (`nav.typing`) lives in core/nav; everything here is local to
 * the input area and safe for other areas to read.
 */

export type ModelMode = 'auto' | 'fast' | 'thorough' | 'chosen' | 'agent';

/** A file the user added; shown as a picture inside the text when it is an image. */
export interface Attachment {
	id: string;
	file: File;
	/** Object URL for pictures; released when the attachment is removed or sent. */
	url?: string;
	/** Marked screenshot of a result (drawing); flies back to the result when the field closes. */
	fromDrawing?: boolean;
}

/** The opened result a question is about. */
export interface About {
	/** The chat it is asked in; another chat's message never takes it along. */
	cardId: string;
	embedId: string;
	type: string;
	app: string;
}

/** The opened article a question is about; it is no stored result, so the words name it. */
export interface AboutArticle {
	cardId: string;
	mention: string;
}

export const input = $state({
	/** The next message names this result; taken away once it is sent. */
	about: null as About | AboutArticle | null,
	/** Plus menu open (only the choices; the field comes after picking). */
	plusOpen: false,
	/** Model menu above the field open. */
	modelOpen: false,
	/** Full model list ("Choose a model") open. */
	modelListOpen: false,
	model: 'auto' as ModelMode,
	/** Id of the model picked in the full list, when model === 'chosen'. */
	chosenModelId: null as string | null,
	chosenModelName: null as string | null,
	/** Dictation: 0 off, 1 holding, 2 locked (slid up while holding). */
	dictation: 0 as 0 | 1 | 2,
	attachments: [] as Attachment[],
	/** The bar shrinks while the user scrolls the content above it (prototype `.bar.s`). */
	small: false,
	/** Short message on top of the screen (prototype `.toast`). */
	toast: null as { text: string; error?: boolean } | null,
	/** A file is dragged over the window. */
	dragging: false,
	/** The camera with its shutter fills the screen, so the bar steps aside. */
	cameraOpen: false,
	/** The places (drafts.ts) whose message is on its way: their field cannot send a second one until it has left. */
	onTheWay: [] as string[],
	/** The check for personal data has been running for long enough that the person is told. */
	checking: false,
	/** An opened result or question fills the screen, not a chat: words sent now are not seen there. */
	overResult: false,
	/** The last try did not go out: a file that cannot be added, or '' when trying again can help. Stays until the next try or change. */
	notSent: null as string | null
});

/** Shows a short message on top; the deck of notices (notifications/) takes it away after its time. */
export function showToast(text: string, error = false): void {
	input.toast = { text, error };
}

/** Scrollers call this with their scroll position so the three buttons shrink while reading. */
export function setBarSmall(small: boolean): void {
	if (input.small !== small) input.small = small;
}

let seq = 0;
export function addAttachment(file: File, fromDrawing = false): Attachment {
	const a: Attachment = {
		id: `att-${Date.now()}-${seq++}`,
		file,
		url: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
		fromDrawing
	};
	input.attachments.push(a);
	return a;
}

export function removeAttachment(id: string): void {
	const i = input.attachments.findIndex((a) => a.id === id);
	if (i < 0) return;
	const [a] = input.attachments.splice(i, 1);
	if (a.url) URL.revokeObjectURL(a.url);
}
