/**
 * Drawing on an opened visual result (prototype `S.ink`, `S.pen`, `S.col`). The strokes are
 * kept on top of the result, never in it: the result itself is never changed. Coordinates
 * are in a 1000 x 625 box over the picture (the prototype's `viewBox`), so the strokes stay
 * in place at any size. The colour picked lives in `nav.pen` (core); picking a colour
 * freezes an interactive result, picking it again releases it.
 */
import { nav } from '../core/nav.svelte';

export interface Stroke {
	color: string;
	points: [number, number][];
}

export const PEN_COLOURS = [
	{ id: 'red', value: '#e5342b', label: 'Red pen' },
	{ id: 'blue', value: '#2f6fdb', label: 'Blue pen' },
	{ id: 'yellow', value: '#f2b200', label: 'Yellow pen' }
] as const;

export const BOX = { w: 1000, h: 625 } as const;

export const ink = $state({
	/** Card the strokes belong to; switching cards clears them. */
	cardId: null as string | null,
	strokes: [] as Stroke[],
	/** Strokes are with the text field as a marked screenshot (hidden on the result). */
	handedOff: false
});

/** Binds the ink to a card; switching to another card drops the old strokes. Call from an effect. */
export function bindInk(cardId: string): void {
	if (ink.cardId === cardId) return;
	ink.cardId = cardId;
	ink.strokes = [];
	ink.handedOff = false;
	nav.pen = null;
}

/** Strokes of a card (pure read, safe in `$derived`). */
export function strokesFor(cardId: string): Stroke[] {
	return ink.cardId === cardId ? ink.strokes : [];
}

/** Picking a colour turns the pen on; picking the same colour again turns it off. */
export function pickColour(value: string): void {
	nav.pen = nav.pen === value ? null : value;
}

export function undo(): void {
	ink.strokes.pop();
}

export function clearInk(): void {
	ink.strokes = [];
	ink.handedOff = false;
	nav.pen = null;
}

export function pathOf(s: Stroke): string {
	return 'M' + s.points.map((p) => `${p[0].toFixed(0)} ${p[1].toFixed(0)}`).join('L');
}
