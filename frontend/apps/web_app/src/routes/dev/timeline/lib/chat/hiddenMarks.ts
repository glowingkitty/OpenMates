/**
 * The marks of private details in a sent question (design version 13, additions 2.4 and 2.5): the
 * bubble keeps the soft marks, and a marked word only shows that it was hidden from the AI.
 */
import type { Message } from '@repo/ui';
import type { PIIMatch, PIIType } from '@openmates/ui/src/components/enter_message/services/piiDetectionService';
import { detailsOf } from '../input/privateFinds';

type Hidden = NonNullable<Message['pii_mappings']>;

/** Where the hidden words stand; of two that overlap, the one that begins first, then the longer one. */
function placesOf(hidden: Hidden, words: string): PIIMatch[] {
	const all = hidden.flatMap(({ original, placeholder, type }) => {
		const found: PIIMatch[] = [];
		for (let at = words.indexOf(original); at >= 0; at = words.indexOf(original, at + original.length)) {
			found.push({ type: type as PIIType, match: original, startIndex: at, endIndex: at + original.length, placeholder, id: placeholder });
		}
		return found;
	});
	all.sort((x, y) => x.startIndex - y.startIndex || y.endIndex - x.endIndex);
	let end = 0;
	return all.filter((place) => place.startIndex >= end && (end = place.endIndex) > 0);
}

/**
 * What was hidden in this very question, the longest first. A word hidden in another question may
 * have been shared in this one. The check hides a name word by word; as in the text field, its
 * parts are one mark.
 */
export function hiddenIn(question: Pick<Message, 'pii_mappings'>, words: string): Hidden {
	const hidden = (question.pii_mappings ?? []).filter((m) => m.original !== '' && words.includes(m.original));
	const whole = new Map<string, Hidden[number]>();
	for (const { text, parts } of detailsOf(words, placesOf(hidden, words))) {
		if (parts.length > 1) whole.set(text, { original: text, placeholder: parts.map((part) => part.placeholder).join(' '), type: parts[0].type });
	}
	return [...whole.values(), ...hidden].sort((x, y) => y.original.length - x.original.length);
}

const MARK = '[data-pii-type]';
const PRESSES = ['click', 'keydown'] as const;

/**
 * In the current app a press on such a word hides or shows it. Here it only tells, so a press on it
 * goes no further than the bubble. Keys other than Enter and Space keep working.
 */
export function onlyTells(bubble: HTMLElement): { destroy: () => void } {
	const stop = (event: Event): void => {
		if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return;
		if (event.target instanceof Element && event.target.closest(MARK)) event.stopPropagation();
	};
	for (const type of PRESSES) bubble.addEventListener(type, stop, true);
	return {
		destroy: () => {
			for (const type of PRESSES) bubble.removeEventListener(type, stop, true);
		}
	};
}
