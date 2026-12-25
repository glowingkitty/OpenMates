/**
 * What the person marks on an opened result page (design "Marking, drawing and talking about it"):
 * words with the yellow text marker, lines in three colours. The page itself is never changed. The
 * marks go along with the next thing they write or say, as a picture of that part of the page.
 */
import { PEN_COLOURS } from '../draw/ink.svelte';

export type Tool = 'words' | (typeof PEN_COLOURS)[number]['value'];

export type Mark =
	| { kind: 'words'; range: Range }
	/** Points as parts of the page's width and height, so a line keeps its place when the page changes its size. */
	| { kind: 'line'; colour: string; points: [number, number][] };

export class PageMarks {
	list = $state.raw<Mark[]>([]);
	/** Picked tool while the row is open; null: the page scrolls and nothing is drawn. */
	tool = $state<Tool | null>(null);

	toggle(first: Tool): void {
		this.tool = this.tool ? null : first;
	}
	add(mark: Mark): void {
		this.list = [...this.list, mark];
	}
	/** Replaces the mark that is being made. */
	change(mark: Mark): void {
		this.list = [...this.list.slice(0, -1), mark];
	}
	undo(): void {
		this.list = this.list.slice(0, -1);
	}
	clear(): void {
		this.list = [];
		this.tool = null;
	}
}

export interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Where the words of a range stand, line by line, seen from the page's own corner. */
export function wordBoxes(range: Range, page: Element): Box[] {
	const corner = page.getBoundingClientRect();
	const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
	const boxes: Box[] = [];
	const part = document.createRange();
	for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) {
		if (!(node instanceof Text) || !range.intersectsNode(node)) continue;
		part.setStart(node, node === range.startContainer ? range.startOffset : 0);
		part.setEnd(node, node === range.endContainer ? range.endOffset : node.length);
		for (const r of part.getClientRects()) {
			if (r.width > 0) boxes.push({ x: r.left - corner.left, y: r.top - corner.top, width: r.width, height: r.height });
		}
	}
	return boxes;
}

/** The letter at a place on the screen; null beside the words. */
export function letterAt(x: number, y: number, page: Element): { node: Text; offset: number } | null {
	let node: Node | undefined;
	let offset = 0;
	if (document.caretPositionFromPoint) {
		const at = document.caretPositionFromPoint(x, y);
		node = at?.offsetNode;
		offset = at?.offset ?? 0;
	} else {
		const at = document.caretRangeFromPoint(x, y);
		node = at?.startContainer;
		offset = at?.startOffset ?? 0;
	}
	return node instanceof Text && page.contains(node) ? { node, offset } : null;
}

/** From one letter to another, in either direction, always whole words. */
export function wholeWords(a: { node: Text; offset: number }, b: { node: Text; offset: number }): Range {
	const order = a.node === b.node ? a.offset - b.offset : a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_PRECEDING ? 1 : -1;
	const [from, to] = order <= 0 ? [a, b] : [b, a];
	const range = document.createRange();
	let start = from.offset;
	while (start > 0 && /\S/.test(from.node.data[start - 1])) start -= 1;
	let end = to.offset;
	while (end < to.node.length && /\S/.test(to.node.data[end])) end += 1;
	range.setStart(from.node, start);
	range.setEnd(to.node, end);
	return range;
}

export const linePath = (points: [number, number][], width: number, height: number): string =>
	'M' + points.map(([x, y]) => `${(x * width).toFixed(1)} ${(y * height).toFixed(1)}`).join('L');
