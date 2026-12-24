/**
 * Puts words or a file into the text field for the person to look at and send; never sends them.
 * What was already typed stays in front.
 */
import { tick } from 'svelte';
import { nav } from '../core/nav.svelte';
import { addAttachment } from './inputState.svelte';

/** The field, opened when it was closed, with the caret behind its last word. */
async function openField(): Promise<HTMLElement> {
	nav.typing = true;
	await tick();
	const field = document.querySelector<HTMLElement>('[data-testid="tl-field"]');
	if (!field) throw new Error('The text field did not open');
	field.focus({ preventScroll: true });
	const caret = getSelection();
	caret?.selectAllChildren(field);
	caret?.collapseToEnd();
	return field;
}

export async function prefillWords(words: string): Promise<void> {
	const field = await openField();
	// As typed text: the browser keeps line breaks and nothing in it is read as markup.
	document.execCommand('insertText', false, field.innerText.trim() ? `\n${words}` : words);
}

/** The current app adds the output of a program as a file of this name, ready for a question about it. */
export async function prefillOutput(output: string): Promise<void> {
	const words = output.trimEnd();
	if (!words.trim()) return;
	addAttachment(new File([words], 'run-output.txt', { type: 'text/plain' }));
	await openField();
}
