/**
 * Jumping inside a timeline page (prototype `toDay` / rail jump): smooth scroll to a heading or
 * card, then the chosen card pops and the others fade for 1.3 s. Reduced motion: instant, no pop.
 */
const LOOK_MS = 1300;
let lookTimer: ReturnType<typeof setTimeout> | null = null;

/** Top of `el` inside the scroller's content, independent of offsetParent. */
export function topIn(sc: HTMLElement, el: Element): number {
	return el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
}

function behaviour(): ScrollBehavior {
	return matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

export function scrollToEl(sc: HTMLElement, el: Element, offset: number): void {
	sc.scrollTo({ top: Math.max(0, topIn(sc, el) - offset), behavior: behaviour() });
}

export function jumpToCard(sc: HTMLElement, id: string): void {
	const el = sc.querySelector(`[data-card-id="${CSS.escape(id)}"]`);
	if (!el) return;
	scrollToEl(sc, el, 90);
	if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
	if (lookTimer) clearTimeout(lookTimer);
	sc.querySelectorAll('.pop').forEach((p) => p.classList.remove('pop'));
	sc.classList.add('look');
	el.classList.add('pop');
	lookTimer = setTimeout(() => {
		sc.classList.remove('look');
		el.classList.remove('pop');
		lookTimer = null;
	}, LOOK_MS);
}

/** Free space below the large card when the list rests at Now. */
const NOW_FOOT = 12;

/**
 * Prototype `toDay`: how far below the top edge the Now heading lands. On a low screen, or with the
 * keyboard open, it lands higher: the large card is on the screen as a whole.
 */
export function nowOffset(sc: HTMLElement, lap: boolean): number {
	const drawn = drawnOffset(sc, lap);
	const card = sc.querySelector('.nowx');
	const heading = sc.querySelector('h2.nowh');
	if (!card || !heading) return drawn;
	const height = card.getBoundingClientRect().bottom - heading.getBoundingClientRect().top;
	return Math.max(0, Math.min(drawn, Math.floor(sc.clientHeight - height - NOW_FOOT)));
}

function drawnOffset(sc: HTMLElement, lap: boolean): number {
	const project = (sc.dataset.page ?? 'all') !== 'all';
	if (!project) return lap ? 44 : 158;
	// A project page shows more of its past.
	return Math.min(lap ? 400 : 430, Math.round(sc.clientHeight * 0.7));
}

export function jumpToHeading(sc: HTMLElement, key: string, offset = 10): void {
	const el = sc.querySelector(`[data-day="${CSS.escape(key)}"]`);
	if (el) scrollToEl(sc, el, offset);
}
