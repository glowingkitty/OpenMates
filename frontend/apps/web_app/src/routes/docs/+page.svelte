<!-- /docs: the four parts of the documentation with the pages most people look for. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { sections } from '$lib/docs/data';
	import Icon from '$lib/docs/Icon.svelte';
	import Seo from '$lib/docs/Seo.svelte';
	import Tile from '$lib/docs/Tile.svelte';

	// The landing page links to /docs#apps, which an older /docs page can open too.
	onMount(() => {
		if (location.hash === '#apps') void goto('/docs/apps', { replaceState: true });
	});
</script>

<Seo title="Docs" description="How to use OpenMates, how it works, how to build with it and how to run your own server." path="/docs" />
<h1 class="only">Documentation</h1>
{#each sections as section (section.id)}
	<h2 data-testid="docs-section"><Icon name={section.icon} size={22} />{section.title}</h2>
	<div class="two">
		{#each section.featured as id (id)}
			{@const entry = section.pages.find((page) => page.id === id)}
			{#if entry}<Tile id="{section.id}/{id}" href={entry.href} title={entry.menu} tint={entry.tint} />{/if}
		{/each}
	</div>
	<a class="all" href="/docs/{section.id}" data-testid="docs-all-{section.id}">All {section.pages.length} pages<Icon name="back" size={18} /></a>
{/each}

<style>
	.only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
	}
	.all {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 13px 20px;
		border-radius: 99px;
		background: var(--btn);
		font-weight: 600;
		font-size: 16px;
		line-height: 1.4;
	}
	.all :global(i) {
		transform: scaleX(-1);
	}
</style>
