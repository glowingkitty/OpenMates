/**
 * Project pages of the timeline: "All projects" plus every real project, in the order of the
 * projects strip. The swipe between them is shared by the strip (names follow the finger) and
 * the timeline pages (the next project slides in): `swipe.k` is the drag offset in pages.
 */
import { nav } from '../core/nav.svelte';
import { projectList } from '../data/projectList.svelte';
import type { ProjectRef } from '../core/types';
import { ALL_PROJECTS } from './views';

export interface Page {
	/** null = All projects. */
	id: string | null;
	name: string;
	project?: ProjectRef;
}

export const swipe = $state({ k: 0, dragging: false, animating: false });

export function pages(): Page[] {
	return [
		{ id: null, name: ALL_PROJECTS },
		...projectList.items.map((p) => ({ id: p.id, name: p.name, project: p }))
	];
}

/** Index of the current project filter among `pages()`; unknown ids fall back to All. */
export function pageIndex(list: Page[] = pages()): number {
	const i = list.findIndex((p) => p.id === nav.project);
	return i < 0 ? 0 : i;
}

const SLIDE_MS = 320;
const easeOut = (t: number): number => 1 - Math.pow(1 - t, 3);

/** Slides from the current drag offset to page `target` (prototype: 320 ms, ease-out cubic). */
export function slideTo(target: number): void {
	const list = pages();
	const from = pageIndex(list);
	const to = Math.max(0, Math.min(list.length - 1, target));
	const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
	const startK = swipe.k;
	const endK = to - from;
	const finish = () => {
		nav.project = list[to].id;
		swipe.k = 0;
		swipe.animating = false;
	};
	if (reduce || startK === endK) {
		finish();
		return;
	}
	swipe.animating = true;
	const t0 = performance.now();
	const step = (now: number) => {
		const t = Math.min(1, (now - t0) / SLIDE_MS);
		swipe.k = startK + (endK - startK) * easeOut(t);
		if (t < 1) requestAnimationFrame(step);
		else finish();
	};
	requestAnimationFrame(step);
}
