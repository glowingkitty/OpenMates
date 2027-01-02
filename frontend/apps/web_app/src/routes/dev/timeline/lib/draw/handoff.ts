/**
 * The marked screenshot (prototype `shot()` + `fly()`): when the text field opens while
 * there are strokes on the result, a picture of the result with the strokes is made and goes
 * into the field as an attachment. It flies there (.72 s: jumps up 34 px first, then falls
 * in) and flies back when the field closes without sending. After sending, the strokes are
 * gone; the result itself was never changed.
 */
import { tick } from 'svelte';
import { addAttachment, input, removeAttachment } from '../input/inputState.svelte';
import { BOX, ink, clearInk, pathOf } from './ink.svelte';

const FLY_MS = 720;

function reducedMotion(): boolean {
	return matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function loadImage(url: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = () => reject(new Error('The result picture could not be read for the drawing'));
		img.src = url;
	});
}

/** Picture of the result with the strokes drawn into it, at the size it has on screen x2. */
async function makeShot(holder: HTMLElement): Promise<File> {
	const r = holder.getBoundingClientRect();
	const scale = 2;
	const canvas = document.createElement('canvas');
	canvas.width = Math.round(r.width * scale);
	canvas.height = Math.round(r.height * scale);
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error('Drawing: no canvas');
	ctx.fillStyle = getComputedStyle(holder).getPropertyValue('--card').trim() || 'white';
	ctx.fillRect(0, 0, canvas.width, canvas.height);
	const src = holder.querySelector<HTMLImageElement>('img[data-shot-source]')?.src;
	if (src) {
		const img = await loadImage(src);
		// Same "cover" fit as on screen.
		const k = Math.max(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight);
		const w = img.naturalWidth * k;
		const h = img.naturalHeight * k;
		ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
	}
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';
	ctx.lineWidth = 5 * scale;
	for (const s of ink.strokes) {
		ctx.strokeStyle = s.color;
		ctx.stroke(
			new Path2D(
				pathOf({
					color: s.color,
					points: s.points.map(([x, y]) => [(x / BOX.w) * canvas.width, (y / BOX.h) * canvas.height])
				})
			)
		);
	}
	const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
	if (!blob) throw new Error('Drawing: the screenshot could not be made');
	return new File([blob], 'drawing.png', { type: 'image/png' });
}

function fly(url: string, from: DOMRect, to: HTMLElement, landing: boolean): Promise<void> {
	const b = to.getBoundingClientRect();
	const e = document.createElement('img');
	e.src = url;
	e.alt = '';
	Object.assign(e.style, {
		position: 'fixed',
		zIndex: '99',
		borderRadius: '20px',
		boxShadow: '0 18px 50px rgba(20,26,50,.35)',
		objectFit: 'cover',
		pointerEvents: 'none',
		left: `${from.left}px`,
		top: `${from.top}px`,
		width: `${from.width}px`,
		height: `${from.height}px`
	});
	document.body.append(e);
	const x = b.left + b.width / 2 - from.left - from.width / 2;
	const y = b.top + b.height / 2 - from.top - from.height / 2;
	const k = b.width / from.width;
	const up = y > 0 ? -34 : 16;
	to.style.opacity = '0';
	const an = e.animate(
		[
			{ transform: 'none', easing: 'cubic-bezier(.2,.7,.3,1)' },
			{
				transform: `translateY(${up}px) scale(${y > 0 ? 1.035 : 1.2})`,
				offset: 0.3,
				easing: 'cubic-bezier(.55,0,.75,.35)'
			},
			{ transform: `translate(${x}px,${y}px) scale(${k})` }
		],
		{ duration: reducedMotion() ? 1 : FLY_MS }
	);
	return an.finished.then(() => {
		e.remove();
		to.style.opacity = '';
		if (landing && !reducedMotion())
			to.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.12)' }, { transform: 'scale(1)' }], {
				duration: 320
			});
	});
}

/** Called when the text field opens: hands the strokes to the field as a marked screenshot. */
export async function handDrawingToField(): Promise<void> {
	if (ink.strokes.length === 0 || ink.handedOff) return;
	const holder = document.querySelector<HTMLElement>('[data-testid="tl-result-holder"]');
	if (!holder) return;
	const from = holder.getBoundingClientRect();
	const file = await makeShot(holder);
	const att = addAttachment(file, true);
	ink.handedOff = true;
	await tick();
	await tick();
	const target = document.querySelector<HTMLElement>(`[data-att="${att.id}"]`);
	if (target && att.url) await fly(att.url, from, target, true);
}

/** Called when the field closes without sending: the screenshot flies back onto the result. */
export function onDrawingBack(ed: HTMLElement): void {
	const att = input.attachments.find((a) => a.fromDrawing);
	if (!att) return;
	const el = ed.querySelector<HTMLElement>(`[data-att="${att.id}"]`);
	const holder = document.querySelector<HTMLElement>('[data-testid="tl-result-holder"]');
	const from = el?.getBoundingClientRect();
	const url = att.url;
	el?.remove();
	removeAttachmentKeepUrl(att.id);
	ink.handedOff = false;
	if (from && holder && url) {
		void tick().then(() => {
			const inkEl = holder.querySelector<HTMLElement>('[data-testid="tl-ink"]') ?? holder;
			void fly(url, from, inkEl, false).then(() => URL.revokeObjectURL(url));
		});
	} else if (url) URL.revokeObjectURL(url);
}

/** Removes the attachment but leaves its picture alive for the flight back. */
function removeAttachmentKeepUrl(id: string): void {
	const a = input.attachments.find((x) => x.id === id);
	if (a) a.url = undefined;
	removeAttachment(id);
}

/** After the message with the drawing was sent: the strokes are done. */
export function drawingSent(): void {
	if (ink.handedOff) clearInk();
}
