/**
 * Which card titles need a second line, known before the card is drawn. Days off screen are
 * skipped by layout, so their height must be right in advance; otherwise the list jumps while
 * someone scrolls up (Safari does not correct that by itself).
 */
import type { TimelineCard } from '../core/types';

/** Title of a small card (timeline.css `.g .c .t h3`). */
const FONT = '500 14.5px';
/** Beside the first line: the tick or question mark with its gap, and the project icon with its gap. */
const MARK = 28;
const ICON = 32;
/** Screens below 360 px have cards below this width, with smaller titles and marks. */
const NARROW = { below: 151, mark: 24, icon: 26, title: 13.5 / 14.5 };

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

/** Lines of titles that keep the room they had, by card id. */
export type Held = ReadonlyMap<string, 1 | 2>;

function isLong(c: TimelineCard, cell: number, measure: Measure): boolean {
	const narrow = cell < NARROW.below;
	const [mark, icon, size] = narrow ? [NARROW.mark, NARROW.icon, NARROW.title] : [MARK, ICON, 1];
	return Math.ceil(measure(c.title) * size) > cell - mark - (c.project ? icon : 0);
}

/** Number of card pairs in which a title does not fit into one line. `cell`: width of one card. */
export function longRows(cards: TimelineCard[], cell: number, measure: Measure, held?: Held): number {
	const long = (c: TimelineCard | undefined): boolean => {
		if (!c) return false;
		const lines = held?.get(c.id);
		return lines === undefined ? isLong(c, cell, measure) : lines === 2;
	};
	let rows = 0;
	for (let i = 0; i < cards.length; i += 2) if (long(cards[i]) || long(cards[i + 1])) rows += 1;
	return rows;
}

/**
 * While someone reads further up, a card that gets another name or state keeps the lines its title
 * had. A name that shrinks from two lines to one would otherwise pull up every card below it.
 */
export function titleKeeper(): (cards: TimelineCard[], reading: boolean, cell: number, measure: Measure) => Held {
	const stood = new Map<string, TimelineCard>();
	return (cards, reading, cell, measure) => {
		if (!reading) stood.clear();
		const held = new Map<string, 1 | 2>();
		for (const c of cards) {
			const was = stood.get(c.id);
			if (!was) stood.set(c.id, c);
			else if (was.title !== c.title || was.state !== c.state || !was.project !== !c.project) {
				held.set(c.id, isLong(was, cell, measure) ? 2 : 1);
			}
		}
		return held;
	};
}
