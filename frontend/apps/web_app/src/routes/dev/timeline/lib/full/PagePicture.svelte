<!--
  PagePicture: the picture at the top of a result page (drawing l01, `.hro`), always the same shape.
  Its own picture; when it has none or it does not load, the icon of the page on a ground in the
  icon's own colour; without an icon, the symbol of the app. Pictures come through the image proxy.
-->
<script lang="ts">
	import { MAX_WIDTH_FAVICON, MAX_WIDTH_HEADER_IMAGE, proxyFavicon, proxyImage } from '@openmates/ui/src/utils/imageProxy';
	import AppDot from '../chat/AppDot.svelte';
	import type { ResultPage } from './resultPages';
	import { colourOf } from './iconColour';

	let { picture, app }: { picture: ResultPage['picture']; app: string } = $props();

	const sources = $derived([
		{ url: proxyImage(picture.image, MAX_WIDTH_HEADER_IMAGE), small: false },
		{ url: picture.icon ? proxyImage(picture.icon, MAX_WIDTH_FAVICON) : proxyFavicon(picture.page), small: true }
	]);
	let failed = $state<string[]>([]);
	let ground = $state('');
	let loaded = $state('');
	const source = $derived(sources.find((s) => s.url && !failed.includes(s.url)));
</script>

<span
	class="page-pic"
	class:ground={!source || source.small}
	style:--c={ground || `var(--color-app-${app}-start, var(--main-b))`}
	data-testid="tl-page-picture"
	data-look={source ? (source.small ? 'icon' : 'picture') : 'app'}
>
	<!-- The symbol stands there until the icon has come, so the ground is never empty. -->
	{#if !source || (source.small && loaded !== source.url)}<AppDot {app} size={92} />{/if}
	{#if source}
		{@const { url, small } = source}
		<!-- With "anonymous" the drawn-on page can be made into a picture; the proxy allows this page to read it. -->
		<img
			class:small
			class:waits={small && loaded !== url}
			src={url}
			alt=""
			crossorigin="anonymous"
			decoding="async"
			onload={(e) => {
				ground = small ? colourOf(e.currentTarget as HTMLImageElement) : '';
				loaded = url;
			}}
			onerror={() => failed.push(url)}
		/>
	{/if}
</span>

<style>
	/* Not "hero": the timeline styles that name for its large card. */
	.page-pic {
		position: relative;
		display: grid;
		place-items: center;
		width: 100%;
		aspect-ratio: 1.6;
		border-radius: 26px;
		overflow: hidden;
		background: var(--btn);
	}
	.ground {
		background: linear-gradient(145deg, color-mix(in srgb, var(--c) 14%, var(--card)), color-mix(in srgb, var(--c) 38%, var(--card)));
	}
	.page-pic > :global(*) {
		grid-area: 1 / 1;
	}
	.waits {
		visibility: hidden;
	}
	img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.small {
		width: 92px;
		height: 92px;
		border-radius: 26px;
		object-fit: contain;
	}
</style>
