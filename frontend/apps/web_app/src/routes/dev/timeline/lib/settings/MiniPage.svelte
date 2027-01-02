<!--
  MiniPage: the small picture of the timeline in light or dark (drawing `mini`), on the Look card
  and at the top of the Look page. It shows the person's own newest cards; a plain colour shape
  stands where there is no card yet.
-->
<script lang="ts">
	import { timeline } from '../data/cards.svelte';
	import CardPic from '../timeline/CardPic.svelte';
	import { S } from './strings';

	let { dark = false, large = false }: { dark?: boolean; large?: boolean } = $props();

	const now = $derived(timeline.sections.now ?? timeline.all[0]);
	const before = $derived(timeline.all.filter((card) => card !== now).slice(0, 2).reverse());
</script>

<span class="mn1" class:dk={dark} class:large aria-hidden="true" data-testid="tl-set-mini">
	<s></s>
	<span class="g2x">
		{#each [0, 1] as i (i)}
			{#if before[i]}<CardPic card={before[i]} />{:else}<u class:b={i === 1}></u>{/if}
		{/each}
	</span>
	<b>{S.look.now}</b>
	<span class="o1">{#if now}<CardPic card={now} />{:else}<u class="c"></u>{/if}</span>
</span>

<style>
	/* Each half has its own look, whatever the page around it has (values of core/tokens.css). */
	.mn1 {
		--card: #fff;
		--ink: #17191e;
		--btn: #e6ebfb;
		--bi: #3753b4;
		display: block;
		flex: 1;
		min-width: 0;
		height: 100%;
		padding: 11px 11px 0;
		box-sizing: border-box;
		overflow: hidden;
		background: #fbfbfd;
		color: var(--ink);
	}
	.dk {
		--card: #1f232c;
		--ink: #f3f4f7;
		--btn: #272f47;
		--bi: #b1c3ff;
		background: #111318;
	}
	.large {
		padding: 20px 20px 0;
	}
	s {
		display: block;
		width: 44%;
		height: 5px;
		margin-bottom: 8px;
		border-radius: 3px;
		background: currentColor;
		opacity: 0.25;
	}
	.large s {
		height: 8px;
		margin-bottom: 13px;
	}
	b {
		display: block;
		margin: 6px 0 4px;
		font-size: 10px;
		font-weight: 700;
	}
	.large b {
		margin: 10px 0 7px;
		font-size: 15px;
	}
	.g2x {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 5px;
	}
	.large .g2x {
		gap: 9px;
	}
	.o1 {
		display: block;
		padding: 3px;
		border-radius: 9px;
		background: var(--card);
		box-shadow: 0 3px 10px rgb(38 52 110 / 0.2);
	}
	.large .o1 {
		padding: 5px;
		border-radius: 15px;
	}
	.mn1 :global(.pic),
	u {
		display: block;
		aspect-ratio: 1.6;
		border-radius: 5px;
	}
	.large :global(.pic),
	.large u {
		border-radius: 9px;
	}
	/* A card without a picture: its icon, in the size of this small page. */
	.mn1 :global(.pic.none) {
		display: grid;
		padding: 0;
	}
	.mn1 :global(.pic.none .ic) {
		width: auto;
		height: 46%;
		aspect-ratio: 1;
		border-radius: 28%;
	}
	.mn1 :global(.pic.none .gl svg) {
		width: 34%;
		height: auto;
		margin: auto;
	}
	u {
		background: #b9c8f6;
	}
	u.b {
		background: #f3cf9c;
	}
	u.c {
		background: #b5dcc8;
	}
	.dk u {
		filter: brightness(0.8);
	}
</style>
