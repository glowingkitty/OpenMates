/** The headings below the past, in the order in which they stand on the timeline and in its list. */
import type { DayPart } from '../core/nav.svelte';
import type { TimelineCard, TimelineSections } from '../core/types';
import { QuietSection, forYouError, nextError, summaryOf } from './parts';
import { T } from './strings';

export interface Heading {
	key: 'running' | 'now' | 'quiet' | 'next' | 'foryou';
	label: string;
}

/** Beside the morning or evening summary a chat that has just finished stands among the running ones. */
export const runningLabel = (cards: readonly TimelineCard[]): string =>
	cards.every((c) => c.state === 'done') ? T.justFinished : T.running;

/** `all`: the page of all projects; quiet hours and For you belong to no single project. */
export function closingOf(sections: TimelineSections, all: boolean, part: DayPart): Heading[] {
	const out: Heading[] = [];
	if (sections.running.length > 0) out.push({ key: 'running', label: runningLabel(sections.running) });
	if (sections.now || (all && summaryOf(part))) out.push({ key: 'now', label: 'Now' });
	if (all && part === 'evening' && QuietSection) out.push({ key: 'quiet', label: 'Quiet hours' });
	if (sections.next.length > 0 || (all && nextError())) out.push({ key: 'next', label: 'Next' });
	if (all && (sections.starters || sections.forYou.length > 0 || forYouError())) out.push({ key: 'foryou', label: 'For you' });
	return out;
}
