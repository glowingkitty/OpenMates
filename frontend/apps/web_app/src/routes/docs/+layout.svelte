<!-- figma-visual-proof: not-required. Not made from a Figma file; only the example sentence of the Figma skill names it. -->
<!-- The frame of the documentation. The interactive list of the REST interface (/docs/api) has its own look. -->
<script lang="ts">
	import { afterNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import Frame from '$lib/docs/Frame.svelte';
	import '$lib/docs/docs.css';

	let { children } = $props();
	let scroller = $state<HTMLElement>();
	const own = $derived(page.url.pathname.startsWith('/docs/api'));

	export const snapshot = { capture: () => scroller?.scrollTop ?? 0, restore: (top: number) => scroller?.scrollTo(0, top) };
	afterNavigate(({ type, to }) => {
		if (type === 'link' || type === 'goto') if (!to?.url.hash) scroller?.scrollTo(0, 0);
	});
</script>

{#if own}{@render children()}{:else}<Frame bind:scroller>{@render children()}</Frame>{/if}
