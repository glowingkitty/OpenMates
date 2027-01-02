/**
 * The four questions to start with that stand under "For you" while an account has at most one
 * chat (approved file: docs/design-concepts/timeline-2026-12/first-steps/index.html). They are
 * fixed examples, not ideas made for this person; those take the place from the second chat on, so
 * both never show at once. A tap asks exactly the words of the card, the same way as the first screen.
 */
import { get } from 'svelte/store';
import { text } from '@repo/ui';
import { nav } from '../core/nav.svelte';
import { timeline } from '../data/cards.svelte';
import { input } from '../input/inputState.svelte';
import { prefillWords } from '../input/prefill';
import { submit } from '../input/send';
import { S } from '../input/strings';
import { F, type Starter } from './strings';

/** The one conversation: a question asked with no card open (input/drafts.ts). */
export const NO_CARD = '';

class Starters {
	/** Asked since the page was opened; such a card is not offered twice. */
	asked = $state.raw<readonly string[]>([]);
	/** At most the first chat is there. An unknown number of chats shows nothing. */
	private few = $derived(
		timeline.ready && timeline.error === null && timeline.total !== null && timeline.total <= 1 && timeline.all.length <= 1
	);
	list: readonly Starter[] = $derived(
		this.few ? F.starters.filter((starter) => !this.asked.includes(starter.words)) : []
	);
}
export const starters = new Starters();

/** The message on top of the screen, if it is one about something that failed. */
const failure = (): string | null => (input.toast?.error ? input.toast.text : null);

/**
 * Sends the words of `question` the normal way, as if typed with no card open. If that fails they wait in the field with the line that says so.
 * Returns true when the question went out.
 */
export async function askStarter(question: string): Promise<boolean> {
	if (nav.open || input.onTheWay.includes(NO_CARD)) return false;
	const words = get(text)(question);
	input.toast = null;
	const clean = await submit([words], { html: '', files: [] });
	// Without other words in the field `clean` says that it went out. With some, a failure has left its line
	// or its message. A new card is no sign: the words can go on in the chat that is already there.
	if (clean || (input.notSent === null && failure() === null)) {
		starters.asked = [...starters.asked, question];
		return true;
	}
	await prefillWords(words);
	// Said once, above the words: the general line, or the reason if there is one.
	const said = failure() ?? '';
	input.toast = null;
	input.notSent = said === S.notSentElsewhere ? '' : said;
	return false;
}
