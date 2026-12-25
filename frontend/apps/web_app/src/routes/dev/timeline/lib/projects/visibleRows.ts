/** Which rows of a long list of equally high cards are drawn: those on the screen and a screen's height before and after it. */
export interface Rows {
	from: number;
	/** The first row that is not drawn any more. */
	to: number;
}

/**
 * `above`: how much of the list lies above the upper edge of the view (negative while the list
 * starts further down). `step`: height of a row with its gap. `reach`: what is drawn beyond the view.
 */
export function visibleRows(list: { rows: number; step: number; above: number; height: number; reach: number }): Rows {
	const { rows, step, above, height, reach } = list;
	const row = (y: number): number => Math.min(rows, Math.max(0, y));
	// At least one row stays, so the height of a row can always be measured.
	const from = Math.min(Math.max(0, rows - 1), row(Math.floor((above - reach) / step)));
	return { from, to: Math.max(Math.min(rows, from + 1), row(Math.ceil((above + height + reach) / step))) };
}
