<!--
  EventText: what is stored of an event below its facts (drawing l32): its description, who
  organises it, and where it is, with the map of the current app.
-->
<script lang="ts">
	import EmbedLeafletMap from '@openmates/ui/src/components/embeds/EmbedLeafletMap.svelte';
	import { eventDescriptionMarkdown } from '@openmates/ui/src/components/embeds/events/eventDescription';
	import MarkdownContent from '@openmates/ui/src/components/embeds/MarkdownContent.svelte';
	import type { Content } from '../pictures/results/fields';
	import type { EventLook } from './event';
	import { S } from './strings';

	let { content }: { content: Content; used: string } = $props();

	const event = $derived(content.event as EventLook);
	const people = $derived(content.people as string);

	/** With a finger the page scrolls over the map; two fingers move the map. */
	function ready(map: unknown): void {
		if (matchMedia('(pointer: coarse)').matches) (map as { dragging: { disable: () => void } }).dragging.disable();
	}
</script>

{#await eventDescriptionMarkdown(event.description) then words}
	{#if words}<div class="rdt" data-testid="tl-event-text"><MarkdownContent content={words} /></div>{/if}
{/await}
{#if people}<p class="by" data-testid="tl-event-people">{people}</p>{/if}
{#if event.at || event.address}
	<h2>{S.whereItIs}</h2>
	{#if event.address}<p class="by" data-testid="tl-event-address">{event.address}</p>{/if}
	{#if event.at}
		<div class="map" data-testid="tl-event-map">
			<EmbedLeafletMap center={event.at} zoom={13} markers={[{ ...event.at, label: event.venue || event.title, testId: 'tl-event-pin' }]} controlStyle="compact" scrollWheelZoom={false} onMapReady={ready} />
		</div>
	{/if}
{/if}

<style>
	.rdt :global(.markdown-content) {
		font-size: 17px;
		line-height: 1.5;
		color: var(--ink);
		overflow-wrap: anywhere;
	}
	h2 {
		font-size: 18px;
		font-weight: 600;
		margin: 20px 0 9px;
		color: var(--ink);
	}
	.by {
		margin: 9px 0;
		font-size: 15px;
		line-height: 1.4;
		color: var(--mut);
	}
	.map {
		/* The map layers its own parts; they stay below the marks and the buttons. */
		isolation: isolate;
		height: 220px;
		border-radius: 26px;
		overflow: hidden;
	}
	/* While something is marked, the finger draws and does not move the map. */
	:global(.still) .map {
		pointer-events: none;
	}
</style>
