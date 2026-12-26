<!-- /docs/<part> and /docs/<part>/<page>, from docs/pages.yml and docs/<part>/<page>.md. -->
<script lang="ts">
	import Art from '$lib/docs/Art.svelte';
	import Blocks from '$lib/docs/Blocks.svelte';
	import InCode from '$lib/docs/InCode.svelte';
	import Loop from '$lib/docs/Loop.svelte';
	import { LOOPS } from '$lib/docs/pictures';
	import Seo from '$lib/docs/Seo.svelte';
	import Tile from '$lib/docs/Tile.svelte';
	import type { Page, PageEntry, Section } from '$lib/docs/types';

	let { data }: { data: { section: Section; entry?: PageEntry; page?: Page } } = $props();
	const loop = $derived(data.entry && LOOPS[`${data.section.id}/${data.entry.id}`]);
</script>

{#if data.page && data.entry}
	<Seo title={data.page.title} description={data.page.intro} path={data.entry.href} />
	{#key data.entry.href}
		<div class="hero" class:moves={!!loop} style:background="var(--{data.entry.tint})" data-testid="docs-picture"><Art id="{data.section.id}/{data.entry.id}" />{#if loop}<Loop {loop} />{/if}</div>
		<h1>{data.page.title}</h1>
		<p>{data.page.intro}</p>
		<Blocks blocks={data.page.blocks} />
		<InCode links={data.page.code} checked={data.page.checked} />
	{/key}
{:else}
	<Seo title={data.section.title} description={data.section.intro} path="/docs/{data.section.id}" />
	<h1>{data.section.title}</h1>
	<p class="intro">{data.section.intro}</p>
	<div class="two">
		{#each data.section.pages as entry (entry.id)}<Tile id="{data.section.id}/{entry.id}" href={entry.href} title={entry.menu} tint={entry.tint} />{/each}
	</div>
{/if}

<style>
	.hero {
		display: grid;
		place-items: center;
		height: 190px;
		overflow: hidden;
		border-radius: 26px;
	}
	.hero > :global(.art) {
		zoom: 1.5;
	}
	@media (prefers-reduced-motion: no-preference) {
		.moves > :global(.art) {
			display: none;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.moves > :global(.loop) {
			display: none;
		}
	}
	.intro {
		margin-top: -8px;
	}
	@media (min-width: 1000px) {
		.hero {
			height: 230px;
		}
		.hero > :global(.art) {
			zoom: 1.85;
		}
	}
</style>
