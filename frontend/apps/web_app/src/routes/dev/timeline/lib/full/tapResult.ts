/**
 * Tapping a result in the chat opens it. The existing previews open only through their own small
 * "Details" button and swallow a tap on the rest, so such a tap is passed on to that button: the
 * preview still decides by itself what opens and whether it may.
 */

const RESULT = '.tl-root .unified-embed-preview.chat-result';
const OPEN = '[data-testid="result-preview-expand"]';
/** Things inside a preview that react to a tap themselves. */
const OWN = 'button, a, input, textarea, select, summary, video, audio, iframe, [role="button"], [role="slider"], [contenteditable="true"]';

/** The button that opens the tapped result; null when the tap was meant for something else. */
export function openerOf(target: EventTarget | null): HTMLElement | null {
	const el = target instanceof Element ? target : null;
	const result = el?.closest(RESULT);
	if (!el || !result || el.closest('[data-full-frame]')) return null;
	const own = el.closest(OWN);
	if (own && result.contains(own)) return null;
	return result.querySelector<HTMLElement>(OPEN);
}

/** Watches taps while mounted; returns the function that stops it. */
export function watchResultTaps(): () => void {
	const onClick = (e: MouseEvent): void => {
		if (e.defaultPrevented || e.button !== 0) return;
		// Marking words in a result is not a tap.
		if (window.getSelection()?.isCollapsed === false) return;
		openerOf(e.target)?.click();
	};
	window.addEventListener('click', onClick, true);
	return () => window.removeEventListener('click', onClick, true);
}
