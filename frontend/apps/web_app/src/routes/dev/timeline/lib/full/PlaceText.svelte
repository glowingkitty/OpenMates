<!-- PlaceText: what is stored of a place below its facts: its photo, what it is, its hours, website and telephone, and where the facts come from. -->
<script lang="ts">
	import { MAX_WIDTH_HEADER_IMAGE, proxyImage } from '@openmates/ui/src/utils/imageProxy';
	import type { Content } from '../pictures/results/fields';
	import type { PlaceLook } from './place';
	import { S } from './strings';

	let { content }: { content: Content; used: string } = $props();

	const place = $derived(content.place as PlaceLook);
	const site = $derived(place.website ? new URL(place.website).hostname.replace(/^www\./, '') : '');
	let failed = $state('');
</script>

{#if place.image && failed !== place.image}
	<!-- With "anonymous" the drawn-on page can be made into a picture; the proxy allows this page to read it. -->
	<img src={proxyImage(place.image, MAX_WIDTH_HEADER_IMAGE)} alt={place.title} crossorigin="anonymous" decoding="async" onerror={() => (failed = place.image)} data-testid="tl-place-photo" />
{/if}
{#if place.description}<p data-testid="tl-place-text">{place.description}</p>{/if}
{#if place.kind && place.address}<p class="by" data-testid="tl-place-kind">{place.kind}</p>{/if}
{#if place.hours.length}
	<h2>{S.openingHours}</h2>
	<ul data-testid="tl-place-hours">
		{#each place.hours as day, n (n)}<li>{day}</li>{/each}
	</ul>
{/if}
{#if site}<a href={place.website} target="_blank" rel="noopener noreferrer" data-testid="tl-place-website">{site}</a>{/if}
{#if place.phone}<a href="tel:{place.phone.replace(/[^+\d]/g, '')}" data-testid="tl-place-phone">{place.phone}</a>{/if}
{#if place.origin && place.originHref}<a class="by" href={place.originHref} target="_blank" rel="noopener noreferrer" data-testid="tl-place-origin">{place.origin}</a>{/if}

<style>
	img {
		display: block;
		width: 100%;
		aspect-ratio: 1.6;
		margin-bottom: 16px;
		border-radius: 26px;
		object-fit: cover;
	}
	p,
	li,
	a {
		font-size: 17px;
		line-height: 1.5;
		color: var(--ink);
		overflow-wrap: anywhere;
	}
	p {
		margin: 0 0 9px;
	}
	h2 {
		margin: 20px 0 9px;
		font-size: 18px;
		font-weight: 600;
		color: var(--ink);
	}
	li {
		margin: 0;
		padding: 0;
	}
	ul {
		margin: 0 0 13px;
		padding: 0;
		list-style: none;
	}
	a {
		display: flex;
		align-items: center;
		min-height: 44px;
		color: var(--bi);
	}
	.by {
		font-size: 15px;
		color: var(--mut);
	}
</style>
