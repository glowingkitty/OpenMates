<!--
  ResultRows: a list of what a search found (drawing l31, `.rws`), a line each: a small tile, the
  title, its details and a short value at the end. A tap opens it in the same frame; Back leads to the list again.
-->
<script module lang="ts">
	export interface Row {
		/** Undefined when it is stored inside its search. */
		embedId?: string;
		type?: string;
		title: string;
		detail: string;
		tile?: { words: string; ground: string };
		/** Shown in place of the tile's words, through the image proxy. */
		image?: string;
		/** Stands at the end of the line. */
		end?: string;
	}
</script>

<script lang="ts">
	import { MAX_WIDTH_PREVIEW_THUMBNAIL, proxyImage } from '@openmates/ui/src/utils/imageProxy';
	import type { Content } from '../pictures/results/fields';

	let { content }: { content: Content; used: string } = $props();

	const found = $derived(content.found as { rows: (Row | 'waits' | null)[]; chatId: string });

	const notes = $derived((content.notes as string[] | undefined) ?? []);
	let failed = $state<string[]>([]);

	/** Announced from the line itself, so the frame knows that it was opened from this list (card/EmbedOverlay.svelte). */
	function open(e: MouseEvent, { embedId, type }: Row): void {
		const detail = { embedId, embedType: type, sourceChatId: found.chatId };
		e.currentTarget?.dispatchEvent(new CustomEvent('embedfullscreen', { detail, bubbles: true }));
	}
</script>

<div class="rows" data-testid="tl-rows">
	{#each found.rows as row, n (n)}
		{#if row === 'waits'}
			<div class="row waits" aria-hidden="true" data-testid="tl-row-waits"></div>
		{:else if row}
			<button class="row" disabled={!row.embedId} onclick={(e) => open(e, row)} data-testid="tl-row">
				{#if row.tile}<span class="tile" style:background={row.tile.ground}>{#if row.image && !failed.includes(row.image)}{@const image = row.image}<img src={proxyImage(image, MAX_WIDTH_PREVIEW_THUMBNAIL)} alt="" crossorigin="anonymous" decoding="async" onerror={() => failed.push(image)} />{:else}{row.tile.words}{/if}</span>{/if}
				<span class="say"><b>{row.title}</b>{#if row.detail}<small>{row.detail}</small>{/if}</span>
				{#if row.end}<span class="end">{row.end}</span>{/if}
				{#if row.embedId}<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>{/if}
			</button>
		{/if}
	{/each}
	{#each notes as note, n (n)}<p data-testid="tl-rows-note">{note}</p>{/each}
</div>

<style>
	.rows {
		display: grid;
		gap: 9px;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 13px;
		width: 100%;
		min-height: 76px;
		padding: 9px 10px 9px 9px;
		border-radius: 20px;
		text-align: left;
		color: var(--ink);
		background: var(--card);
		box-shadow:
			inset 0 0 0 1px var(--line),
			0 2px 8px rgba(30, 40, 90, 0.06);
	}
	.waits {
		opacity: 0.5;
	}
	.tile {
		flex: none;
		display: grid;
		place-items: center;
		overflow: hidden;
		width: 78px;
		height: 58px;
		border-radius: 14px;
		font-size: 25px;
		font-weight: 700;
		color: #17191e;
	}
	img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.end {
		flex: none;
		font-size: 16px;
		font-weight: 600;
	}
	p {
		margin: 4px 0 0;
		font-size: 14px;
		line-height: 1.4;
		color: var(--mut);
	}
	.say {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	b {
		display: block;
		font-size: 16px;
		font-weight: 600;
		line-height: 1.25;
	}
	small {
		display: block;
		margin-top: 1px;
		font-size: 14px;
		line-height: 1.3;
		color: var(--mut);
	}
	svg {
		flex: none;
		color: var(--bi);
	}
</style>
