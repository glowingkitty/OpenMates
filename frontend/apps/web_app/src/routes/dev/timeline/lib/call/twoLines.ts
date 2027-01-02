/**
 * Which part of a message the call bar shows: two lines, never more. As long as all of it fits,
 * all of it. After that whole sentences, as many of the last ones as fit; and when even the last
 * sentence is too long, its newest words after "…", so it is clear that something came before.
 */

/** Measures in the bar itself: does this text fit into so many lines? */
export type Fits = (text: string, lines: 1 | 2) => boolean;

function starts(text: string, granularity: 'sentence' | 'word'): number[] {
	const parts = [...new Intl.Segmenter(undefined, { granularity }).segment(text)];
	return parts.filter((part) => granularity === 'sentence' || part.isWordLike).map((part) => part.index);
}

/** The words as shown when the message is cut at `from`. */
export function shownFrom(text: string, from: number): string {
	const whole = from === 0 || starts(text, 'sentence').includes(from);
	return (whole ? '' : '… ') + text.slice(from).trim();
}

/**
 * Where the shown part begins. `from` is where it began before: while words arrive it stays
 * there until the two lines are full, then the upper line leaves and the lower one moves up.
 */
export function beginAt(text: string, from: number, fits: Fits): number {
	if (fits(shownFrom(text, from), 2)) return from;
	const sentences = starts(text, 'sentence');
	const sentence = sentences.find((at) => at > from && fits(shownFrom(text, at), 2));
	if (sentence !== undefined) return sentence;
	const words = starts(text, 'word');
	let begin = Math.max(from, sentences.at(-1) ?? 0);
	while (!fits(shownFrom(text, begin), 2)) {
		const at = begin;
		const second = words.find((word, i) => word > at && !fits(shownFrom(text.slice(0, words[i + 1]), at), 1));
		if (second === undefined) return begin;
		begin = second;
	}
	return begin;
}
