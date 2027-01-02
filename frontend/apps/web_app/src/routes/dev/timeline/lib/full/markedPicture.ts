/**
 * A picture of the marked part of a result page, for the next message. It is drawn from what stands
 * on the page: grounds, pictures and words at their places, then the marks. Nothing is asked for again.
 */
import { linePath, wordBoxes, type Mark } from './marks.svelte';

const AROUND = 90;
const SCALE = 2;
const LINE = 5;

interface Span {
	top: number;
	bottom: number;
}

function spanOf(marks: Mark[], page: HTMLElement): Span {
	const height = page.offsetHeight;
	const ys = marks.flatMap((m) =>
		m.kind === 'line' ? m.points.map(([, y]) => y * height) : wordBoxes(m.range, page).flatMap((b) => [b.y, b.y + b.height])
	);
	return { top: Math.max(0, Math.min(...ys) - AROUND), bottom: Math.min(height, Math.max(...ys) + AROUND) };
}

/** A picture of another site without its permission (the parts of a map) would make the whole drawing unreadable. */
const readable = (img: HTMLImageElement): boolean => img.crossOrigin !== null || new URL(img.currentSrc, location.href).origin === location.origin || /^(data|blob):/.test(img.currentSrc);

function drawPicture(ctx: CanvasRenderingContext2D, img: HTMLImageElement, r: DOMRect, x: number, y: number): void {
	const cover = getComputedStyle(img).objectFit === 'cover';
	const k = (cover ? Math.max : Math.min)(r.width / img.naturalWidth, r.height / img.naturalHeight);
	const [w, h] = [img.naturalWidth * k, img.naturalHeight * k];
	ctx.save();
	ctx.beginPath();
	ctx.roundRect(x, y, r.width, r.height, cover ? parseFloat(getComputedStyle(img.parentElement ?? img).borderRadius) || 0 : 0);
	ctx.clip();
	ctx.drawImage(img, x + (r.width - w) / 2, y + (r.height - h) / 2, w, h);
	ctx.restore();
}

function drawWords(ctx: CanvasRenderingContext2D, node: Text, corner: DOMRect): void {
	const style = getComputedStyle(node.parentElement ?? document.body);
	ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
	ctx.fillStyle = style.color;
	const word = document.createRange();
	for (const found of node.data.matchAll(/\S+/g)) {
		word.setStart(node, found.index);
		word.setEnd(node, found.index + found[0].length);
		const r = word.getBoundingClientRect();
		const m = ctx.measureText(found[0]);
		const own = m.fontBoundingBoxAscent + m.fontBoundingBoxDescent;
		if (r.width > 0) ctx.fillText(found[0], r.left - corner.left, r.top - corner.top + (m.fontBoundingBoxAscent * r.height) / own);
	}
}

/** `ground` and `marker`: the colours of the screen behind the page and of the text marker. */
export async function markedPicture(page: HTMLElement, marks: Mark[], ground: string, marker: string): Promise<File> {
	const { top, bottom } = spanOf(marks, page);
	const corner = page.getBoundingClientRect();
	const canvas = document.createElement('canvas');
	canvas.width = Math.round(page.offsetWidth * SCALE);
	canvas.height = Math.round((bottom - top) * SCALE);
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error('Marking: no canvas');
	ctx.scale(SCALE, SCALE);
	ctx.fillStyle = ground;
	ctx.fillRect(0, 0, page.offsetWidth, bottom - top);
	ctx.translate(0, -top);
	const walker = document.createTreeWalker(page, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (n) =>
		n instanceof SVGElement ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
	);
	const words: Text[] = [];
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (node instanceof Text) words.push(node);
		if (!(node instanceof HTMLElement)) continue;
		const style = getComputedStyle(node);
		// One box for each line it runs over.
		for (const r of node.getClientRects()) {
			const [x, y] = [r.left - corner.left, r.top - corner.top];
			if (node instanceof HTMLImageElement) {
				if (node.complete && node.naturalWidth > 0 && readable(node)) drawPicture(ctx, node, r, x, y);
				continue;
			}
			ctx.fillStyle = style.backgroundColor;
			ctx.beginPath();
			ctx.roundRect(x, y, r.width, r.height, parseFloat(style.borderRadius) || 0);
			ctx.fill();
		}
	}
	ctx.fillStyle = marker;
	for (const m of marks) if (m.kind === 'words') for (const b of wordBoxes(m.range, page)) ctx.fillRect(b.x, b.y, b.width, b.height);
	for (const node of words) drawWords(ctx, node, corner);
	ctx.lineCap = ctx.lineJoin = 'round';
	ctx.lineWidth = LINE;
	for (const m of marks) {
		if (m.kind !== 'line') continue;
		ctx.strokeStyle = m.colour;
		ctx.stroke(new Path2D(linePath(m.points, page.offsetWidth, page.offsetHeight)));
	}
	const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
	if (!blob) throw new Error('Marking: the picture could not be made');
	return new File([blob], 'marked.png', { type: 'image/png' });
}
