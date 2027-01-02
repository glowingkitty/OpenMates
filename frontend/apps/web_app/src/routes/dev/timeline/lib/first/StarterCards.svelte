<!--
  StarterCards: the cards under "For you" of a new account, as in the approved file
  docs/design-concepts/timeline-2026-12/first-steps/index.html. `current`: only the page that is
  shown carries test ids. What they are and when they are there: starters.svelte.ts.
-->
<script lang="ts">
	import { text } from '@repo/ui';
	import { input } from '../input/inputState.svelte';
	import { NO_CARD, askStarter, starters } from './starters.svelte';
	import { F } from './strings';

	let { current }: { current: boolean } = $props();
	const busy = $derived(input.onTheWay.includes(NO_CARD));
</script>

<div class="g fy starters">
	{#each starters.list as starter (starter.words)}
		<button type="button" disabled={busy} onclick={() => void askStarter(starter.words)} data-testid={current ? 'tl-starter' : undefined}>
			<span class="sign" style:background={starter.ground} aria-hidden="true">{starter.sign}</span>
			<h3><em>{$text(F.ask)}</em> {$text(starter.words)}</h3>
		</button>
	{/each}
</div>

<style>
	button {
		display: block;
		width: 100%;
		text-align: left;
	}
	.sign {
		display: flex;
		align-items: center;
		justify-content: center;
		aspect-ratio: 1.6;
		border-radius: 18px;
		font-size: 58px;
		line-height: 1.4;
		color: #17191e;
	}
	:global(.tl-root .tlv .starters) h3 {
		font-size: 14.5px;
		font-weight: 500;
		line-height: 1.35;
		margin-top: 8px;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}
	em {
		font-style: normal;
		font-weight: 700;
		color: #3450b8;
	}
	:global(.tl-root.dark) em {
		color: #9fb3ff;
	}
	/* On a wide screen as wide as the first card. */
	:global(.tl-root.lap .tlv .starters),
	:global(.tl-root.lap .tlv h2:has(+ .starters)) {
		width: min(640px, 100%);
		margin-left: auto;
		margin-right: auto;
	}
	:global(.tl-root.lap .tlv .g.starters) {
		gap: 18px 12px;
	}
	/* The first card stands high up with these below it, also where the screen has room to spare. */
	:global(.tl-root .pages > .sc > .in:has(> .tlv > .starters)) {
		justify-content: flex-start;
	}
</style>
