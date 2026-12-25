<!--
  CardRows: a grid of equally high cards, two in a row, that draws only the rows near the screen.
  The rows that are not drawn keep their room, so the page is as long as with all of them and a
  place in it stays where it is. Needs the scrolling element of the view (.tl-pj) around it.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { ProjectItemViewModel } from '@openmates/ui/src/services/projectService';
	import { visibleRows, type Rows } from './visibleRows';

	let {
		items,
		card,
		onDrawn
	}: { items: ProjectItemViewModel[]; card: Snippet<[ProjectItemViewModel]>; onDrawn?: (items: ProjectItemViewModel[]) => void } = $props();

	const COLUMNS = 2;
	/** Drawn before the height of a row is known. */
	const FIRST_ROWS = 6;
	let grid = $state<HTMLElement>();
	let rows = $state.raw<Rows>({ from: 0, to: FIRST_ROWS });
	/** Height of a row with its gap; 0 until measured. */
	let step = $state(0);

	const count = $derived(Math.ceil(items.length / COLUMNS));
	const from = $derived(Math.min(rows.from, Math.max(0, count - 1)));
	const to = $derived(Math.min(rows.to, count));
	const drawn = $derived(items.slice(from * COLUMNS, to * COLUMNS));

	$effect(() => onDrawn?.(drawn));

	$effect(() => {
		const node = grid;
		const scroller = node?.closest<HTMLElement>('.tl-pj');
		if (!node || !scroller) return;
		const total = count;
		let frame = 0;
		const look = (): void => {
			frame = 0;
			const first = node.firstElementChild;
			const view = scroller.getBoundingClientRect();
			// Under an opened chat the page may have no size; what was drawn stays then.
			if (!first || view.height === 0) return;
			const height = first.getBoundingClientRect().height + parseFloat(getComputedStyle(node).rowGap);
			if (height <= 0) return;
			step = height;
			const next = visibleRows({ rows: total, step: height, above: view.top - node.getBoundingClientRect().top, height: view.height, reach: view.height });
			if (next.from !== rows.from || next.to !== rows.to) rows = next;
		};
		const soon = (): void => void (frame ||= requestAnimationFrame(look));
		const sizes = new ResizeObserver(soon);
		sizes.observe(node);
		sizes.observe(scroller);
		scroller.addEventListener('scroll', soon, { passive: true });
		return () => {
			cancelAnimationFrame(frame);
			sizes.disconnect();
			scroller.removeEventListener('scroll', soon);
		};
	});
</script>

<div class="g" bind:this={grid} style:padding-top="{from * step}px" style:padding-bottom="{(count - to) * step}px">
	{#each drawn as item (item.project_item_id)}{@render card(item)}{/each}
</div>
