/**
 * What the look of the sign-in fields needs to know and CSS cannot read: the words of the empty
 * field (they stay above the value as a small label) and how many digits of a code are there. It
 * only writes `data-label` and `--typed` for signIn.css; what is typed is never read out or kept.
 */
const DIGITS = 6;
const FIELD = '.input-wrapper input[placeholder]';

function label(root: HTMLElement): void {
	for (const field of root.querySelectorAll<HTMLInputElement>(FIELD)) {
		const box = field.closest<HTMLElement>('.input-wrapper');
		// "123456" shows the form of a code and is no name for the field.
		const name = /^[\d\s]*$/.test(field.placeholder) ? '' : field.placeholder;
		if (box && (box.dataset.label ?? '') !== name) box.dataset.label = name;
		count(field);
	}
}

function count(field: HTMLInputElement): void {
	// With all digits there, the last box stays the current one.
	if (field.inputMode === 'numeric') field.style.setProperty('--typed', String(Math.min(field.value.length, DIGITS - 1)));
}

export function dressFields(root: HTMLElement): { destroy: () => void } {
	const watch = new MutationObserver(() => label(root));
	watch.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['placeholder', 'disabled', 'class'] });
	const typed = (event: Event): void => {
		if (event.target instanceof HTMLInputElement) count(event.target);
	};
	root.addEventListener('input', typed);
	label(root);
	return {
		destroy: () => {
			watch.disconnect();
			root.removeEventListener('input', typed);
		}
	};
}
