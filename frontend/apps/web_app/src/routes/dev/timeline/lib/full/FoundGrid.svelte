<!--
  FoundGrid: what a search found (drawings l00 and l09, `.skg`): tile, title, site, of pictures only
  the tile; two side by side, four on a laptop and an iPad. A tap opens the page in the same frame; Back leads to the search again.
-->
<script lang="ts">
	import StepTile from '../chat/StepTile.svelte';
	import type { StepFound } from '../chat/stepFound';
	import type { Content } from '../pictures/results/fields';
	import type { FoundPages } from './foundPages.svelte';

	let { content }: { content: Content; used: string } = $props();

	const found = $derived(content.found as FoundPages);
	/** A picture shows what it is; its name is told to screen readers. */
	const named = $derived(found.kind !== 'images');

	/** Announced from the tile itself, so the frame knows that it was opened from this list (card/EmbedOverlay.svelte). */
	function open(e: MouseEvent, { embedId, type }: StepFound): void {
		const detail = { embedId, embedType: type, sourceChatId: found.chatId };
		e.currentTarget?.dispatchEvent(new CustomEvent('embedfullscreen', { detail, bubbles: true }));
	}
</script>

<div class="grid" class:bare={!named} data-testid="tl-found">
	{#each found.places as place, n (n)}
		{#if place === 'waits'}
			<div class="waits" aria-hidden="true" data-testid="tl-found-waits"><span class="tile"></span>{#if named}<i></i>{/if}</div>
		{:else if place}
			<button aria-label={named ? undefined : place.title} disabled={!place.embedId} onclick={(e) => open(e, place)} data-testid="tl-found-page">
				<span class="tile"><StepTile found={place} app={found.kind} readable /></span>
				{#if named}
					<b>{place.title}</b>
					{#if place.detail}<small>{place.detail}</small>{/if}
				{/if}
			</button>
		{/if}
	{/each}
</div>

<style>
	.grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 19px 13px;
		align-items: start;
	}
	:global(.lap) .grid {
		grid-template-columns: repeat(4, 1fr);
	}
	/* Beside the chat there is no room for four. */
	:global(.lap .beside) .grid {
		grid-template-columns: 1fr 1fr;
	}
	button {
		display: block;
		min-width: 0;
		text-align: left;
		color: var(--ink);
	}
	.tile {
		display: block;
		aspect-ratio: 1.42;
		margin-bottom: 8px;
	}
	.bare {
		gap: 13px;
	}
	.bare .tile {
		margin-bottom: 0;
	}
	.tile > :global(*) {
		border-radius: 20px;
	}
	.waits .tile {
		border-radius: 20px;
		background: var(--btn);
	}
	.waits i {
		display: block;
		width: 70%;
		height: 14px;
		border-radius: 7px;
		background: var(--btn);
	}
	b {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		overflow: hidden;
		overflow-wrap: anywhere;
		font-size: 15.5px;
		font-weight: 600;
		line-height: 1.25;
	}
	small {
		display: block;
		margin-top: 2px;
		font-size: 14px;
		color: var(--mut);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
