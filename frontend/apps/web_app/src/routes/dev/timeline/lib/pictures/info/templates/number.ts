/** One number that answers the question, and up to four of the same unit to compare. */
import { defineTemplate } from '../template';
import type { InfoBase } from '../types';

export interface NumberInfo extends InfoBase {
	template: 'number';
	/** What the number is, at most 40 letters: "Distance to the Moon". */
	title: string;
	/** The number with its unit, at most 12 letters: "384,400 km". */
	value: string;
	/** What makes it easy to grasp, at most 80 letters. A card shows it only without a comparison. */
	text?: string;
	emoji?: string;
	/**
	 * The number itself and others of the same unit, 2 to 4. `name` at most 22 letters, `text` with
	 * the unit and at most 12, `v` is the same value alone, for the length of the bar.
	 */
	compared?: { name: string; text: string; v: number }[];
}

/** The lengths of the bars in percent of the longest. */
export function lengths(values: number[]): number[] {
	const most = Math.max(...values, 0);
	return values.map((v) => (most > 0 ? (Math.max(0, v) / most) * 100 : 0));
}

export default defineTemplate<NumberInfo>({
	name: 'number',
	theme: { main: 'sea', contrast: 'peach', a: 'rose', b: 'sky', c: 'mint', d: 'sun' }
});
