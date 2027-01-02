/** One number that answers the question, and up to four of the same unit to compare. */
import { defineTemplate } from '../template';
import type { InfoBase } from '../types';

export interface NumberInfo extends InfoBase {
	template: 'number';
	/** The line that belongs to the number and stands below it, at most 40 letters: "for 1 cup of white rice". */
	title: string;
	/** The number with its unit, at most 16 letters: "2 cups of water". */
	value: string;
	/** What makes it easy to grasp, at most 80 letters. A card shows it only without a comparison. */
	text?: string;
	emoji?: string;
	/**
	 * The number itself and others of the same unit, 2 to 4; what follows in time stands in that order. `name` at most 22 letters, `text` with
	 * the unit and at most 12, `v` is the same value alone, for the length of the bar.
	 */
	compared?: { name: string; text: string; v: number }[];
}

/** The lengths of the bars in percent of the longest. */
export function lengths(values: number[]): number[] {
	const most = Math.max(...values, 0);
	return values.map((v) => (most > 0 ? (Math.max(0, v) / most) * 100 : 0));
}

/** Fractions in one sign, as their decimals. */
const FRACTIONS: Record<string, string> = { '½': '.5', '¼': '.25', '¾': '.75', '⅓': '.33', '⅔': '.67' };
/** The digits of a number as it is written, without its unit and separators: 1½ and 1.5 are the same. */
const digits = (text: string): string => text.replace(/(\d?)\s?([½¼¾⅓⅔])/g, (_, whole: string, sign: string) => (whole || '0') + FRACTIONS[sign]).replace(/\D/g, '');

/** Which of the compared ones is the number itself, wherever it stands; -1 when none or several are. */
export function askedOf(value: string, compared: { text: string; v: number }[]): number {
	const own = digits(value);
	const same = compared.flatMap(({ text, v }, i) => (own && [digits(text), digits(String(v))].includes(own) ? [i] : []));
	return same.length === 1 ? same[0] : -1;
}

export default defineTemplate<NumberInfo>({
	name: 'number',
	theme: { main: 'sea', contrast: 'peach', a: 'rose', b: 'sky', c: 'mint', d: 'sun' }
});
