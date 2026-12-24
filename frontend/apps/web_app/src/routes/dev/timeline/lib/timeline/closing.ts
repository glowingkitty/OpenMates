/** The headings below the past, in the order in which they stand on the timeline and in its list. */
import type { DayPart } from '../core/nav.svelte';
import type { TimelineSections } from '../core/types';
import { QuietSection, forYouError, nextError } from './parts';

export interface Heading {
	key: 'running' | 'now' | 'quiet' | 'next' | 'foryou';
	label: string;
}

/** `all`: the page of all projects; quiet hours and For you belong to no single project. */
export function closingOf(sections: TimelineSections, all: boolean, part: DayPart): Heading[] {
	const out: Heading[] = [];
	if (sections.running.length > 0) out.push({ key: 'running', label: 'Running' });
	out.push({ key: 'now', label: 'Now' });
	if (all && part === 'evening' && QuietSection) out.push({ key: 'quiet', label: 'Quiet hours' });
	if (sections.next.length > 0 || (all && nextError())) out.push({ key: 'next', label: 'Next' });
	if (all && (sections.forYou.length > 0 || forYouError())) out.push({ key: 'foryou', label: 'For you' });
	return out;
}
