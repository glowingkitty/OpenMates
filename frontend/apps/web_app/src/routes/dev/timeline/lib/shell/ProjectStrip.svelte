<!--
  ProjectStrip: All projects and every real project as names in the centre of the top bar.
  The current one sits in the middle; while the timeline is swiped the names follow the
  finger, and tapping a name slides to that project.
-->
<script lang="ts">
	import { pages, pageIndex, slideTo, swipe } from './pages.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import Glyph from '../core/Glyph.svelte';

	const list = $derived(pages());
	const n = $derived(pageIndex(list));
	let buttons: HTMLButtonElement[] = $state([]);

	const centre = (i: number): number => {
		const b = buttons[i];
		return b ? b.offsetLeft + b.offsetWidth / 2 : 0;
	};
	const shift = $derived.by(() => {
		void list.length;
		const k = swipe.k;
		const base = Math.floor(n + k);
		const f = n + k - base;
		const a = centre(Math.max(0, Math.min(list.length - 1, base)));
		const b = centre(Math.max(0, Math.min(list.length - 1, base + 1)));
		return a + (b - a) * f;
	});
</script>

<nav class="names" aria-label="Projects" data-testid="tl-projects-strip">
	<div style:transform="translateX({-shift}px)">
		{#each list as p, i (p.id ?? '__all')}
			<button
				bind:this={buttons[i]}
				aria-pressed={i === n}
				data-project-id={p.id ?? 'all'}
				onclick={() => slideTo(i)}
				data-testid="tl-project-name"
			>
				{#if p.project}<ProjectIcon icon={p.project.icon} category={p.project.category} />{:else}<span class="hi"><Glyph name="al" size={20} /></span>{/if}
				{p.name}
			</button>
		{/each}
	</div>
</nav>
