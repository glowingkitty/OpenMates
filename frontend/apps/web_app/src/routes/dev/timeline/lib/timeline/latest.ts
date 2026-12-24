/**
 * Now is never empty while there are chats: when nothing runs and nothing waits, the chat used
 * last is the large card. It then leaves its day, so no chat is on the timeline twice.
 */
import type { TimelineSections } from '../core/types';

export function withLatest(sections: TimelineSections): TimelineSections {
	const day = sections.past.at(-1);
	const latest = day?.cards.at(-1);
	if (sections.now || !day || !latest) return sections;
	const rest = day.cards.slice(0, -1);
	const before = sections.past.slice(0, -1);
	return { ...sections, past: rest.length > 0 ? [...before, { ...day, cards: rest }] : before, now: latest };
}
