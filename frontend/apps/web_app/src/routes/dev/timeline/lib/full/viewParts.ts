/**
 * What the full screen frame reads from, and does with, the existing full view inside it.
 *
 * The existing views bring their own bar with close, "more" and single actions. The frame hides
 * that bar and offers the same actions in its own header and menu, so every permission check,
 * handler and state stays the view's own. Results inside a result (one hit of a search) open as
 * a second view on top of the first; everything here speaks to the topmost one.
 */

const VIEW = '.unified-embed-fullscreen-overlay';
const TRIGGER = '.more-trigger';
const CLOSE = '.close-action-row > .button-wrapper:last-child > .header-action';
/** Need the current app's settings panel, which this page does not have. */
const ELSEWHERE = new Set(['embed-share-button', 'embed-report-issue-button', 'embed-show-chat-button']);
/** Shown as their own buttons by the frame. */
const STEPS = new Set(['embed-previous', 'embed-next']);
/** A view offers these outside its bar, so behind a page of our own they belong into the menu. */
const OUTSIDE_BAR = '[data-testid="save-embed-cta"], [data-testid="search-template-save-search"], .maps-search-actions button:first-child';
/** Opens a panel inside the view, which nobody sees behind a page. */
const INSIDE = new Set(['search-template-filter-button']);

export interface ViewAction {
	/** Finds the same button again after the view has drawn its menu anew. */
	key: string;
	label: string;
	glyph: string;
	disabled: boolean;
}

/** Neighbours of a result opened from a list. */
export interface Steps {
	previous: boolean;
	next: boolean;
}

export interface ViewState {
	title: string;
	/** Changes are being edited: saving them is offered in the header. */
	save: 'ready' | 'busy' | null;
	/** A result opened from inside this view lies on top. */
	nested: boolean;
}

const GLYPH: [RegExp, string][] = [
	[/icon_copy/, 'cp'],
	[/icon_download|icon-url-download/, 'dn'],
	[/icon_calendar/, 'al'],
	[/icon_play/, 'pl'],
	[/icon_preview|icon_visible|icon_hidden/, 'eye'],
	[/edit-icon/, 'sk'],
	[/save-icon/, 'ck'],
	[/search-heart|cta-icon/, 'bm'],
	[/icon_project/, 'fo'],
	[/icon_enhance/, 'sp'],
	[/import-icon/, 'up2']
];

function topView(host: HTMLElement): HTMLElement | null {
	const open = [...host.querySelectorAll<HTMLElement>(VIEW)].filter((v) => v.classList.contains('animating-in'));
	return open.at(-1) ?? host.querySelector<HTMLElement>(VIEW);
}

/** The bar of this view only, not of a view lying inside it. */
function barOf(view: HTMLElement | null): HTMLElement | null {
	return view?.querySelector<HTMLElement>(':scope > .fullscreen-container > .embed-top-bar') ?? null;
}

const idOf = (button: Element): string => button.getAttribute('data-testid') ?? '';
const keyOf = (button: Element): string => idOf(button) || labelOf(button);

function labelOf(button: Element): string {
	return (button.querySelector('.action-label, .embed-icon-button-label')?.textContent || button.getAttribute('aria-label') || button.textContent || '').trim();
}

export function readView(host: HTMLElement): ViewState {
	const view = topView(host);
	const bar = barOf(view);
	const save = bar?.querySelector<HTMLButtonElement>('[data-edit-state="save"]');
	return {
		title: view?.querySelector('[data-testid="embed-header-title"]')?.textContent?.trim() ?? '',
		save: save ? (save.disabled ? 'busy' : 'ready') : null,
		nested: host.querySelectorAll(`${VIEW}.animating-in`).length > 1
	};
}

/** `behind`: the view lies unseen behind a page of our own. */
function buttons(bar: HTMLElement, behind: boolean): HTMLElement[] {
	const close = bar.querySelector(CLOSE);
	const found = [...bar.querySelectorAll<HTMLElement>('button, a')].filter(
		(b) => b !== close && !b.matches(`${TRIGGER}, .page-arrow`) && !ELSEWHERE.has(idOf(b)) && !STEPS.has(idOf(b))
	);
	if (!behind) return found;
	const outside = bar.parentElement?.querySelectorAll<HTMLElement>(OUTSIDE_BAR) ?? [];
	return [...found.filter((b) => !INSIDE.has(idOf(b))), ...outside];
}

/** Runs `use` while the view's own menu is drawn, because its entries exist only then. */
function withMenu<T>(host: HTMLElement, use: (bar: HTMLElement) => T, flush: () => void): T | undefined {
	const bar = barOf(topView(host));
	if (!bar) return undefined;
	const trigger = bar.querySelector<HTMLElement>(TRIGGER);
	const opened = trigger?.getAttribute('aria-expanded') === 'false';
	if (opened) {
		trigger?.click();
		flush();
	}
	const result = use(bar);
	flush();
	// Pressing an entry closes that menu by itself.
	if (opened && trigger?.getAttribute('aria-expanded') === 'true') trigger.click();
	return result;
}

export function readActions(host: HTMLElement, flush: () => void, behind = false): ViewAction[] {
	const read = (bar: HTMLElement): ViewAction[] =>
		buttons(bar, behind).map((b) => {
			// Some buttons name their symbol in the class, others in the style.
			const drawn = b.querySelector('[aria-hidden]');
			const icon = `${drawn?.className ?? ''} ${drawn?.getAttribute('style') ?? ''}`;
			return {
				key: keyOf(b),
				label: labelOf(b),
				glyph: GLYPH.find(([name]) => name.test(icon))?.[1] ?? 'ge',
				disabled: b.matches(':disabled')
			};
		});
	return withMenu(host, read, flush) ?? [];
}

/** Presses the view's own button; false when it is no longer there. */
export function runAction(host: HTMLElement, key: string, flush: () => void, behind = false): boolean {
	return (
		withMenu(
			host,
			(bar) => {
				const button = buttons(bar, behind).find((b) => keyOf(b) === key);
				button?.click();
				return !!button;
			},
			flush
		) ?? false
	);
}

/** One button of the view that a page of our own shows itself. */
export interface ViewButton {
	label: string;
	/** The view is at work and shows no button meanwhile. */
	busy: boolean;
}

const buttonIn = (host: HTMLElement, testId: string): HTMLElement | null => topView(host)?.querySelector<HTMLElement>(`[data-testid="${testId}"]`) ?? null;

export function readButton(host: HTMLElement, testId: string): ViewButton | null {
	const button = buttonIn(host, testId);
	return button && { label: labelOf(button), busy: !button.matches('button, a') };
}

export function pressButton(host: HTMLElement, testId: string): void {
	buttonIn(host, testId)?.click();
}

export function pressSave(host: HTMLElement): void {
	barOf(topView(host))?.querySelector<HTMLElement>('[data-edit-state="save"]')?.click();
}

const stepButton = (bar: HTMLElement, to: keyof Steps): HTMLElement | null =>
	bar.querySelector<HTMLElement>(`button[data-testid="embed-${to === 'next' ? 'next' : 'previous'}"]`);

/** The neighbours stand in the view's own menu, so it is drawn for a moment to ask. */
export function readSteps(host: HTMLElement, flush: () => void): Steps {
	const read = (bar: HTMLElement): Steps => ({ previous: !!stepButton(bar, 'previous'), next: !!stepButton(bar, 'next') });
	return withMenu(host, read, flush) ?? { previous: false, next: false };
}

export function pressStep(host: HTMLElement, to: keyof Steps, flush: () => void): void {
	withMenu(host, (bar) => stepButton(bar, to)?.click(), flush);
}

/** Closes a result lying on top of this view; false when only the view itself is open. */
export function closeNested(host: HTMLElement): boolean {
	if (!readView(host).nested) return false;
	const close = barOf(topView(host))?.querySelector<HTMLElement>(CLOSE);
	close?.click();
	return !!close;
}
