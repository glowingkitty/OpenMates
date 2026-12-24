/**
 * Which card titles need a second line, known before the card is drawn. Days off screen are
 * skipped by layout, so their height must be right in advance; otherwise the list jumps while
 * someone scrolls up (Safari does not correct that by itself).
 */
import type { TimelineCard } from '../core/types';

/** Title of a small past card (timeline.css `.past .t h3`). */
const FONT = '500 14px';
/** Beside the title: the tick or question mark with its gap, and the project icon with its gap. */
const MARK = 28;
const ICON = 32;

export type Measure = (title: string) => number;

/** Measures titles in the font of the page; every title once. */
export function titleMeasure(family: string): Measure {
	const pen = document.createElement('canvas').getContext('2d');
	const known = new Map<string, number>();
	if (pen) pen.font = `${FONT} ${family}`;
	return (title) => {
		let width = known.get(title);
		if (width === undefined) {
			width = pen?.measureText(title).width ?? 0;
			known.set(title, width);
		}
		return width;
	};
}

/** Number of card pairs in which a title does not fit into one line. `cell`: width of one card. */
export function longRows(cards: TimelineCard[], cell: number, measure: Measure): number {
	const long = (c: TimelineCard | undefined): boolean =>
		c !== undefined && Math.ceil(measure(c.title)) > cell - MARK - (c.project ? ICON : 0);
	let rows = 0;
	for (let i = 0; i < cards.length; i += 2) if (long(cards[i]) || long(cards[i + 1])) rows += 1;
	return rows;
}
