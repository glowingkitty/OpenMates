/** Marks the words an answer refers to inside drawn text, also when they run over bold or linked parts. */
const plain = (words: string): string => words.replace(/\s/g, ' ').toLowerCase();

/** The first mark; null when the words are not there. */
export function markUsed(host: HTMLElement, used: string): HTMLElement | null {
	const words = plain(used.trim());
	if (!words) return null;
	const pieces: { node: Text; from: number }[] = [];
	let all = '';
	const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
		pieces.push({ node, from: all.length });
		all += node.data;
	}
	const start = plain(all).indexOf(words);
	if (start < 0) return null;
	const end = start + words.length;
	let first: HTMLElement | null = null;
	for (const { node, from } of pieces) {
		const a = Math.max(start - from, 0);
		const b = Math.min(end - from, node.data.length);
		if (a >= b || !node.data.slice(a, b).trim()) continue;
		const range = document.createRange();
		range.setStart(node, a);
		range.setEnd(node, b);
		const mark = document.createElement('mark');
		mark.dataset.testid = 'tl-page-used';
		range.surroundContents(mark);
		first ??= mark;
	}
	return first;
}
