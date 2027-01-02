<!--
  PageMap: the map at the top of a page about places (drawings l20 and l21) and below an event, with
  the map of the current app. With several pins each has its number in the list; a tap on it opens
  that place. With a finger the page scrolls over the map, two fingers move it.
-->
<script lang="ts">
	import EmbedLeafletMap from '@openmates/ui/src/components/embeds/EmbedLeafletMap.svelte';
	import type { Pin } from './places.svelte';
	import type { Point } from './trip';

	let { pins, lines = [], chatId = '', testId = 'tl-page-map' }: { pins: Pin[]; /** The way to get there, dotted. */ lines?: Point[][]; /** The chat they were found in. */ chatId?: string; testId?: string } = $props();

	let box = $state<HTMLElement>();
	const markers = $derived(
		pins.map(({ lat, lon, label, n, embedId }) => ({
			lat, lon, label, ref: embedId, color: '#e2452b', testId: 'tl-page-map-pin',
			selectionKey: n === undefined ? undefined : String(n), iconClass: n === undefined ? undefined : 'default-map-marker tl-numbered'
		}))
	);

	const paths = $derived(lines.map((points) => ({ points, color: '#3a5bd0', weight: 6, opacity: 1, dashArray: '1 13', testId: 'tl-page-map-line' })));

	function ready(map: unknown): void {
		if (matchMedia('(pointer: coarse)').matches) (map as { dragging: { disable: () => void } }).dragging.disable();
	}

	/** Announced from the page, so the frame knows that it was opened from this list (card/EmbedOverlay.svelte). */
	function open(embedId: string): void {
		const detail = { embedId, embedType: pins.find((p) => p.embedId === embedId)?.type, sourceChatId: chatId };
		box?.dispatchEvent(new CustomEvent('embedfullscreen', { detail, bubbles: true }));
	}
</script>

<div class="map" bind:this={box} data-testid={testId}>
	<EmbedLeafletMap center={pins[0]} zoom={15} {markers} {paths} controlStyle="compact" scrollWheelZoom={false} onMapReady={ready} onMarkerSelect={open} />
</div>

<style>
	.map {
		/* The map layers its own parts; they stay below the marks and the buttons. */
		isolation: isolate;
		width: 100%;
		height: 220px;
		border-radius: 26px;
		overflow: hidden;
		background: var(--btn);
	}
	/* While something is marked, the finger draws and does not move the map. */
	:global(.still) .map {
		pointer-events: none;
	}
	.map :global(.tl-numbered::after) {
		content: attr(data-marker-selection-key);
		position: absolute;
		top: 5px;
		left: 50%;
		display: grid;
		place-items: center;
		width: 20px;
		height: 20px;
		border-radius: 50%;
		transform: translateX(-50%);
		background: var(--embed-map-pin-color);
		color: #fff;
		font-size: 14px;
		font-weight: 700;
	}
</style>
