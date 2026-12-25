/** A question with a clear answer: one big word, why, and if it depends on the hour, which hours are good. */
import { defineTemplate } from '../template';
import type { InfoBase } from '../types';

export interface Hour {
	/** As it stands below the bar: "9" or "9 pm". */
	at: string;
	/** How high the bar is. */
	v: number;
	/** The value as words: "24°". Stands above the first, the last good and the highest bar. */
	text?: string;
	good?: boolean;
}

export interface YesNoInfo extends InfoBase {
	template: 'yesno';
	/** "Yes", "No" or "Better not"; at most 14 letters. */
	answer: string;
	/** Why, in at most 48 letters: "Go before 10, then it gets hot". */
	reason?: string;
	emoji?: string;
	/** In their order, 3 to 14. Only values that are known. */
	hours?: Hour[];
}

/** At most `most` hours. Of neighbours that share a place a good one stays, so the good hours stay visible. */
export function fewer(hours: readonly Hour[], most: number): Hour[] {
	const step = Math.ceil(hours.length / most);
	return Array.from({ length: Math.ceil(hours.length / step) }, (_, i) => {
		const group = hours.slice(i * step, (i + 1) * step);
		return group.find((hour) => hour.good) ?? group[0];
	});
}

/** The bars that carry their value: the first, the last good one and the highest. */
export function marked(hours: readonly Hour[]): Set<number> {
	const highest = hours.reduce((best, hour, i) => (hour.v > hours[best].v ? i : best), 0);
	return new Set([0, hours.findLastIndex((hour) => hour.good), highest].filter((i) => i >= 0));
}

export default defineTemplate<YesNoInfo>({
	name: 'yesno',
	theme: { main: 'sun', contrast: 'leaf', a: 'rose', b: 'sky', c: 'leaf', d: 'sand' }
});
