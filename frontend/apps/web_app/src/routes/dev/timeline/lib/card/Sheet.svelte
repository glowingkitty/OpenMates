<!--
  Sheet: the frame of a sheet over an opened card (share, move, report): from below on a phone,
  in the middle on a laptop, with a title and a close button.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import Glyph from '../core/Glyph.svelte';
	import { closeSheet } from './sheets.svelte';
	import { S } from './strings';

	let { title, icon, testid, children }: { title: string; icon: string; testid: string; children: Snippet } = $props();
</script>

<button class="sveil" aria-label={S.closeSheet} data-testid="{testid}-veil" onclick={closeSheet}></button>
<div class="sheet" role="dialog" aria-modal="true" aria-label={title} data-testid="{testid}-sheet">
	<header>
		<b><Glyph name={icon} size={23} />{title}</b>
		<button class="x" aria-label={S.closeSheet} data-testid="{testid}-close" onclick={closeSheet}
			><Glyph name="x" size={22} /></button
		>
	</header>
	{@render children()}
</div>

<style>
	/* Not named "veil": the shell styles that class globally, below the menus. */
	/* The whole window, also behind the buttons below the card. */
	.sveil {
		position: fixed;
		inset: 0;
		z-index: 39;
		background: var(--veil);
	}
	/* While a sheet is open the card lies above the three buttons, so the shade dims them and takes their taps. */
	/* The class stands twice so that this wins over the card's own layer, whichever style is loaded last. */
	:global(.card.card:has(> .sveil)) {
		z-index: 24;
	}
	.sheet {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 40;
		max-height: 86%;
		overflow-y: auto;
		padding: 18px 16px 24px;
		border-radius: 28px 28px 0 0;
		background: var(--card);
		color: var(--ink);
		box-shadow: var(--sh);
	}
	:global(.lap) .sheet {
		left: 50%;
		right: auto;
		bottom: auto;
		top: 50%;
		width: 460px;
		transform: translate(-50%, -50%);
		border-radius: 28px;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 4px 12px;
	}
	b {
		display: flex;
		align-items: center;
		gap: 10px;
		font-weight: 600;
		font-size: 20px;
	}
	.x {
		width: 44px;
		height: 44px;
		border-radius: 22px;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
	}
</style>
