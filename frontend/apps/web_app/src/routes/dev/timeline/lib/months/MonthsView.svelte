<!--
  MonthsView (entry, no props): finished things by month, newest month first (prototype `months`,
  pictures mon and L_mon). Older chats are paged in while the end of the page is near. A tap on a
  month returns to the timeline at that month. The number of things is only shown for a month that
  is completely on this device.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import { go, nav } from '../core/nav.svelte';
	import type { TimelineCard } from '../core/types';
	import { timeline } from '../data/cards.svelte';
	import { loadOlder } from '../data/source';
	import { dayLongLabel, monthKeyOf, monthLabel } from '../data/days';
	import { pending } from '../shell/urlState';
	import CardPic from '../timeline/CardPic.svelte';
	import { mosaic } from './mosaic';
	import '../timeline/timeline.css';
	import './months.css';

	interface Month {
		key: string;
		label: string;
		cards: TimelineCard[];
	}

	/** `all` is newest first, so the months and the cards in them are too. */
	const months = $derived.by((): Month[] => {
		const found = new Map<string, Month>();
		for (const card of timeline.all) {
			if (card.state !== 'done') continue;
			const key = monthKeyOf(card.time);
			const month = found.get(key);
			if (month) month.cards.push(card);
			else found.set(key, { key, label: monthLabel(card.time), cards: [card] });
		}
		return [...found.values()];
	});
	const isWhole = (index: number): boolean => timeline.complete || index < months.length - 1;

	let sc: HTMLDivElement | undefined = $state();
	const NEAR_END = 900;
	function more(): void {
		if (sc && timeline.ready && sc.scrollTop + sc.clientHeight > sc.scrollHeight - NEAR_END) void loadOlder({ auto: true });
	}
	// A page of older chats can end inside the month that is already on screen: ask on.
	$effect(() => {
		void timeline.all;
		if (timeline.ready && !timeline.loadingOlder) void tick().then(more);
	});

	function open(month: Month): void {
		const newest = month.cards[0];
		pending.at = month.key === monthKeyOf(Date.now()) ? null : dayLongLabel(newest.time);
		go({ view: 'timeline', project: null });
	}
</script>

<div class="sc" bind:this={sc} onscroll={more} data-testid="tl-months" data-complete={timeline.complete}>
	<div class="in">
		{#if !timeline.ready}
			<p class="empty" data-testid="tl-loading">Loading your chats…</p>
		{:else if months.length === 0 && timeline.complete}
			<p class="empty" data-testid="tl-months-empty">Nothing is finished yet.</p>
		{/if}
		{#each months as month, index (month.key)}
			<div class="mhr">
				<h2>{month.label}</h2>
				{#if isWhole(index)}
					<span data-testid="tl-month-count">{month.cards.length} {month.cards.length === 1 ? 'thing' : 'things'} done</span>
				{/if}
			</div>
			<button class="mo" aria-label="Open {month.label}" data-testid="tl-month" data-month={month.key} onclick={() => open(month)}>
				{#each mosaic(month.cards.length) as tile, i (month.cards[i].id)}
					<span
						class="mt"
						data-testid="tl-month-tile"
						class:wide={tile.width > 1}
						style:grid-column="{tile.column} / span {tile.width}"
						style:grid-row="{tile.row} / span {tile.height}"
					>
						<CardPic card={month.cards[i]} />
					</span>
				{/each}
			</button>
		{/each}
		{#if timeline.error}<p class="status" role="alert" data-testid="tl-error">{timeline.error}</p>{/if}
		{#if timeline.loadingOlder}
			<p class="mend">Loading older chats…</p>
		{:else if timeline.ready && !timeline.complete}
			<p class="mend"><button data-testid="tl-load-older" onclick={() => void loadOlder()}>Show older chats</button></p>
		{/if}
		{#if nav.device === 'laptop'}<div class="mtail"></div>{/if}
	</div>
</div>
