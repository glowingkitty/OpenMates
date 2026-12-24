/**
 * Holding the view while the list changes. Someone at Now stays at Now. Anyone further up keeps
 * the cards they look at: the view is held by what is on screen and did not change its place, so
 * a chat that gets a new message and moves to Now never takes the view along.
 */
import { nowOffset, topIn } from './jump';

interface Mark {
	/** Card id, or the key of a heading. */
	key: string;
	kind: 'card' | 'day';
	/** The section the card stood in; a card found elsewhere afterwards has moved. */
	section: string;
	/** Distance to the top edge of the view. */
	top: number;
}

export interface Hold {
	sc: HTMLElement;
	atNow: boolean;
	marks: Mark[];
}

/** Where the scroller stands when it rests at Now; null without a Now heading. */
export function nowTop(sc: HTMLElement, lap: boolean): number | null {
	const now = sc.querySelector('h2.nowh');
	if (!now) return null;
	const end = Math.max(0, sc.scrollHeight - sc.clientHeight);
	return Math.min(end, Math.max(0, topIn(sc, now) - nowOffset(sc, lap)));
}

function sectionOf(el: Element): string {
	return el.closest<HTMLElement>('.dg')?.dataset.day ?? el.closest('.run, .nowx, .nx, .fy')?.classList.item(1) ?? 'now';
}

/** What the person sees right before the list changes. `atNow`: the list rests at Now. */
export function holdOf(sc: HTMLElement, atNow: boolean): Hold {
	const y = sc.scrollTop;
	const marks: Mark[] = [];
	const add = (el: HTMLElement, key: string | undefined, kind: Mark['kind'], section: string): void => {
		if (!key) return;
		const top = topIn(sc, el) - y;
		if (top + el.offsetHeight > 0 && top < sc.clientHeight) marks.push({ key, kind, section, top });
	};
	for (const el of sc.querySelectorAll<HTMLElement>('[data-card-id]')) add(el, el.dataset.cardId, 'card', sectionOf(el));
	for (const el of sc.querySelectorAll<HTMLElement>('h2[data-day]')) add(el, el.dataset.day, 'day', '');
	return { sc, atNow, marks };
}

/** Puts the view back after the list changed. */
export function restore({ sc, atNow, marks }: Hold, lap: boolean): void {
	const y = sc.scrollTop;
	let to: number | null = null;
	if (atNow) to = nowTop(sc, lap);
	else {
		for (const mark of marks) {
			const name = mark.kind === 'card' ? 'data-card-id' : 'data-day';
			const el = sc.querySelector(`[${name}="${CSS.escape(mark.key)}"]`);
			if (!el || (mark.kind === 'card' && sectionOf(el) !== mark.section)) continue;
			to = topIn(sc, el) - mark.top;
			break;
		}
	}
	// Writing the same position would still stop a list that is gliding.
	if (to !== null && Math.abs(to - y) >= 1) sc.scrollTop = to;
}
