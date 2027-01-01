<!--
  StepTile: the small picture of one found thing (prototype `.tpc` in the steps). Its own picture;
  when it has none or it does not load, the icon of its page or channel on the colours of the app;
  when there is none either, the symbol of the app.
-->
<script lang="ts">
	import { MAX_WIDTH_FAVICON, MAX_WIDTH_PREVIEW_THUMBNAIL, proxyFavicon, proxyImage } from '@openmates/ui/src/utils/imageProxy';
	import AppDot from './AppDot.svelte';
	import type { StepFound } from './stepFound';

	let { found, app, readable = false }: { found: Omit<StepFound, 'embedId' | 'type'>; app: string; /** On a page that can be drawn on: its picture may be read again. */ readable?: boolean } = $props();

	const sources = $derived([
		{ url: proxyImage(found.image, MAX_WIDTH_PREVIEW_THUMBNAIL), small: false },
		{ url: found.icon ? proxyImage(found.icon, MAX_WIDTH_FAVICON) : proxyFavicon(found.page), small: true }
	]);
	let failed = $state<string[]>([]);
	const source = $derived(sources.find((s) => s.url && !failed.includes(s.url)));
</script>

<span class="tile" style:--c="var(--color-app-{app})" class:ground={!source || source.small}>
	{#if source}
		{@const url = source.url}
		<img class:small={source.small} src={url} alt="" crossorigin={readable ? 'anonymous' : undefined} decoding="async" onerror={() => failed.push(url)} />
	{:else}
		<AppDot {app} size={34} />
	{/if}
	{#if found.length}<em>{found.length}</em>{/if}
</span>

<style>
	.tile {
		position: relative;
		display: grid;
		place-items: center;
		width: 100%;
		height: 100%;
		border-radius: 14px;
		overflow: hidden;
		background: var(--btn);
	}
	.ground::before {
		content: '';
		position: absolute;
		inset: 0;
		background: var(--c);
		opacity: 0.28;
	}
	img {
		position: relative;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.small {
		width: 34px;
		height: 34px;
		border-radius: 10px;
	}
	em {
		position: absolute;
		right: 5px;
		bottom: 5px;
		padding: 4px 5px;
		border-radius: 9px;
		background: rgba(0, 0, 0, 0.73);
		color: var(--on-pic);
		font-size: 12px;
		font-weight: 600;
		line-height: 1;
		font-style: normal;
	}
</style>
