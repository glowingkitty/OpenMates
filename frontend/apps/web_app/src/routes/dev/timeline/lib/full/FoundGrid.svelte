<!--
  FoundGrid: the pages a search found (drawing l00, `.skg`): tile, title, site; two side by side,
  four on a laptop and an iPad. A tap opens the page in the same frame; Back leads to the search again.
-->
<script lang="ts">
	import StepTile from '../chat/StepTile.svelte';
	import type { StepFound } from '../chat/stepFound';
	import type { Content } from '../pictures/results/fields';
	import type { FoundPages } from './foundPages.svelte';

	let { content }: { content: Content; used: string } = $props();

	const found = $derived(content.found as FoundPages);

	/** Announced from the tile itself, so the frame knows that it was opened from this list (card/EmbedOverlay.svelte). */
	function open(e: MouseEvent, { embedId, type }: StepFound): void {
		const detail = { embedId, embedType: type, sourceChatId: found.chatId };
		e.currentTarget?.dispatchEvent(new CustomEvent('embedfullscreen', { detail, bubbles: true }));
	}
</script>

<div class="grid" data-testid="tl-found">
	{#each found.places as place, n (n)}
		{#if place === 'waits'}
			<div class="waits" aria-hidden="true" data-testid="tl-found-waits"><span class="tile"></span><i></i></div>
		{:else if place}
			<button disabled={!place.embedId} onclick={(e) => open(e, place)} data-testid="tl-found-page">
				<span class="tile"><StepTile found={place} app="web" readable /></span>
				<b>{place.title}</b>
				{#if place.detail}<small>{place.detail}</small>{/if}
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
