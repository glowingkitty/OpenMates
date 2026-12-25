/**
 * The results inside an answer (an e-mail, a document, code) are the app's own components. They
 * take what was hidden from the AI in this chat from the app's store, as in the current app; the
 * timeline has to fill it for the chat that is open, or they show the stand-ins.
 */
import type { Message } from '@repo/ui';
import { namesEmbed } from './words';
import { resetEmbedPIIState, setEmbedPIIState } from '@openmates/ui/src/stores/embedPIIStore';

type Hidden = NonNullable<Message['pii_mappings']>;

/** Two chats overlap for a moment while one card closes and another opens: only the last one may clear. */
let shownBy: symbol | undefined;

/** Shows the real words in the results of the open chat; the returned function ends that. */
export function showHiddenInResults(hidden: Hidden): () => void {
	const me = (shownBy = Symbol('open chat'));
	setEmbedPIIState(hidden, true);
	return () => {
		if (shownBy !== me) return;
		shownBy = undefined;
		resetEmbedPIIState();
	};
}

/**
 * The chat a message view is told. With one, it makes a button of every word that was hidden, to hide
 * or show it; without one the word only stands there. Results in the words need their chat.
 */
export function chatOfWords(words: string, hidden: Hidden, chatId: string | null | undefined): string {
	const shown = hidden.some(({ original, placeholder }) => words.includes(placeholder) || words.includes(original));
	return shown && !namesEmbed(words) && !words.includes('](embed:') ? '' : (chatId ?? '');
}

const PRESSED_WORD = 'button.sensitive-text';

/**
 * In the current app a press on such a word in an e-mail hides or shows it. Here the real words
 * always stand, so the word is plain text: not in the row of the Tab key, not told as a button, and
 * a press on it does what a press on the rest of the result does (`.sensitive-text` in ChatThread).
 */
export function plainWords(answer: HTMLElement): { destroy: () => void } {
	const calm = (): void => {
		for (const word of answer.querySelectorAll<HTMLElement>(PRESSED_WORD)) {
			if (word.tabIndex === -1) continue;
			word.tabIndex = -1;
			word.setAttribute('role', 'mark');
			word.removeAttribute('aria-label');
		}
	};
	calm();
	const added = new MutationObserver(calm);
	added.observe(answer, { childList: true, subtree: true });
	return { destroy: () => added.disconnect() };
}
