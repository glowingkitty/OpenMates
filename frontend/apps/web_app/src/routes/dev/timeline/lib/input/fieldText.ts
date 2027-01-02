/**
 * The words of the text field with the place of every letter in it, so that something found in the
 * words can be marked where it stands. A file in the field counts as a gap, its name is not read.
 */

export interface FieldText {
	text: string;
	pieces: { node: Text; from: number }[];
}

export function readField(field: HTMLElement): FieldText {
	const pieces: FieldText['pieces'] = [];
	let text = '';
	const read = (parent: Node): void => {
		for (const node of parent.childNodes) {
			if (node instanceof Text) {
				pieces.push({ node, from: text.length });
				text += node.data.replace(/\u00a0/g, ' ');
			} else if (node instanceof HTMLElement) {
				if (node.dataset.att) text += '\n';
				else if (node.tagName === 'BR') text += '\n';
				else {
					// The browser puts each further line into a block of its own.
					if ((node.tagName === 'DIV' || node.tagName === 'P') && text && !text.endsWith('\n')) text += '\n';
					read(node);
				}
			}
		}
	};
	read(field);
	return { text, pieces };
}

export function rangeOf({ pieces }: FieldText, start: number, end: number): Range | undefined {
	const first = pieces.findLast((p) => p.from <= start);
	const last = pieces.findLast((p) => p.from < end);
	if (!first || !last) return undefined;
	const range = document.createRange();
	range.setStart(first.node, Math.min(start - first.from, first.node.length));
	range.setEnd(last.node, Math.min(end - last.from, last.node.length));
	return range;
}

export interface Box {
	left: number;
	top: number;
	width: number;
	height: number;
}

/** One box for each line the range covers, measured from `origin`. */
export function lineBoxes(range: Range, origin: DOMRect): Box[] {
	const lines: Box[] = [];
	for (const rect of range.getClientRects()) {
		if (rect.width === 0) continue;
		const [left, top] = [rect.left - origin.left, rect.top - origin.top];
		const line = lines.at(-1);
		if (line && Math.abs(line.top - top) < rect.height / 2) {
			const right = Math.max(line.left + line.width, left + rect.width);
			line.left = Math.min(line.left, left);
			line.width = right - line.left;
		} else lines.push({ left, top, width: rect.width, height: rect.height });
	}
	return lines;
}
