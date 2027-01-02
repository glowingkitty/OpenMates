<!--
  ProjectStrip: All projects and every real project as names in the centre of the top bar.
  The current one sits in the middle; while the timeline is swiped the names follow the
  finger, and tapping a name slides to that project. The current name is always shown whole (only
  one that is wider than the strip ends in dots); its neighbours fade out.
-->
<script lang="ts">
	import { pages, pageIndex, slideTo, swipe } from './pages.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import Glyph from '../core/Glyph.svelte';

	const list = $derived(pages());
	const n = $derived(pageIndex(list));
	let buttons: HTMLButtonElement[] = $state([]);
	let row: HTMLDivElement | undefined = $state();
	/** Counts changes of the names' widths (font loaded, name now bold, window resized). */
	let measured = $state(0);
	$effect(() => {
		if (!row) return;
		const watch = new ResizeObserver(() => (measured += 1));
		watch.observe(row);
		for (const b of buttons) if (b) watch.observe(b);
		return () => watch.disconnect();
	});

	const centre = (i: number): number => {
		const b = buttons[i];
		return b ? b.offsetLeft + b.offsetWidth / 2 : 0;
	};
	const half = (i: number): number => (buttons[i]?.offsetWidth ?? 0) / 2;
	/** A measure of the names between which the strip stands right now. */
	function between(of: (i: number) => number): number {
		void list.length;
		void measured;
		const at = n + swipe.k;
		const base = Math.floor(at);
		const a = of(Math.max(0, Math.min(list.length - 1, base)));
		const b = of(Math.max(0, Math.min(list.length - 1, base + 1)));
		return a + (b - a) * (at - base);
	}
	const shift = $derived(between(centre));
	const clear = $derived(between(half));
</script>

<nav class="names" aria-label="Projects" data-testid="tl-projects-strip" style:--half="{clear}px">
	<div bind:this={row} style:transform="translateX({-shift}px)">
		{#each list as p, i (p.id ?? '__all')}
			<button
				bind:this={buttons[i]}
				aria-pressed={i === n}
				data-project-id={p.id ?? 'all'}
				onclick={() => slideTo(i)}
				data-testid="tl-project-name"
			>
				{#if p.project}<ProjectIcon icon={p.project.icon} category={p.project.category} />{:else}<span class="hi"><Glyph name="al" size={21} /></span>{/if}
				<span class="nm">{p.name}</span>
			</button>
		{/each}
	</div>
</nav>
