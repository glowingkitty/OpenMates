<!--
  SummaryCard: "While you slept" or "Your day" on the timeline (pictures morn, eve, L_morn, L_eve;
  prototype `sum`). Up to three finished chats with picture, icon and title; a tap opens the full
  screen, where the pictures move to their places. Draws nothing when no chat finished in that
  time, so the timeline can keep its large card.
-->
<script lang="ts">
	import { go, nav } from '../core/nav.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import CardPic from '../timeline/CardPic.svelte';
	import { chatLook } from '../data/cards.svelte';
	import { nearScreen, pictureOf } from '../data/cardPictures.svelte';
	import { myDays } from '../data/myDays.svelte';
	import { questionPicture } from '../pictures/answer/answerPicture';
	import DrawnPic from '../pictures/DrawnPic.svelte';
	import type { DrawnPicture, TimelineCard } from '../core/types';
	import { forgetPlace } from './scrollPlace';
	import { S, type Which } from './strings';

	let { which }: { which: Which } = $props();

	const shown = $derived(myDays[which].slice(0, 3));
	/** Two pictures leave a hole in the design's grid of three: then the first one fills it. */
	const tiles = $derived(shown.length < 3 ? shown.slice(0, 1) : shown);
	/** Named only while this card is really on screen; the open summary carries the names then. */
	const named = $derived(!nav.open && nav.project === null);

	/**
	 * A small picture on the phone has room for one thing. The heading of a table or a list inside the
	 * answer would not tell which chat it is, so the chat's title stands there; a figure says enough.
	 */
	function titleOf(card: TimelineCard, i: number): DrawnPicture | undefined {
		if (i === 0 || nav.device !== 'phone' || !card.chatId) return undefined;
		const picture = pictureOf(card);
		const words = picture?.url ? undefined : picture?.drawn;
		if (!words || words.figure || words.code) return undefined;
		return questionPicture(card.title, words.tint);
	}

	function open(): void {
		forgetPlace();
		go({ open: { kind: 'summary', which, mode: 'result' } });
	}
</script>

{#if shown.length > 0}
	<button class="sum" onclick={open} data-testid="tl-summary-card" data-which={which}>
		<span class="mos" class:one={tiles.length === 1}>
			{#each tiles as c, i (c.id)}
				{@const title = titleOf(c, i)}
				<i style:view-transition-name={named ? `sm-${c.id}` : undefined}>
					{#if title}
						<span class="pic" data-testid="tl-card-pic" use:nearScreen={c}><DrawnPic picture={title} chat={c.chatId} /></span>
					{:else}
						<CardPic card={c} />
					{/if}
				</i>
			{/each}
		</span>
		<h3>{S.title[which]}</h3>
		<ul>
			{#each shown as c (c.id)}
				{@const look = c.project ?? chatLook(c.id)}
				<li>
					{#if look}<ProjectIcon icon={look.icon} category={look.category} />{/if}
					<span>{c.title}</span>
				</li>
			{/each}
		</ul>
	</button>
{/if}

<style>
	.sum {
		display: block;
		width: 100%;
		padding: 9px;
		border-radius: 26px;
		background: var(--card);
		box-shadow: var(--sh);
	}
	.mos {
		display: grid;
		grid-template: 1fr 1fr / 2fr 1fr;
		gap: 4px;
		aspect-ratio: 2.1;
		border-radius: 18px;
		overflow: hidden;
	}
	.mos i {
		display: block;
		min-height: 0;
		overflow: hidden;
		font-style: normal;
	}
	.mos i:first-child {
		grid-row: span 2;
	}
	.mos.one {
		display: block;
	}
	.mos.one i {
		height: 100%;
	}
	.mos i :global(.pic) {
		height: 100%;
		aspect-ratio: auto;
		border-radius: 0;
	}
	/* These pictures are lower than a card: a line without room moves to the second column, out of sight. */
	.mos i :global(.dp.dp:not(.dp-table, .dp-code) .dp-page) {
		flex-wrap: wrap;
	}
	/* The timeline sizes the titles of its small cards; this one is larger. */
	:global(.tl-root .tlv) .sum h3 {
		margin: 0;
		padding: 12px 10px 0;
		font-size: 19px;
		font-weight: 600;
	}
	ul {
		display: grid;
		gap: 9px;
		margin: 0;
		padding: 12px 10px 6px;
		list-style: none;
	}
	li {
		padding: 0;
		--pi-size: 22px;
		display: flex;
		align-items: center;
		gap: 10px;
		font-size: 15px;
	}
	li span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	:global(.lap) .mos {
		aspect-ratio: 3.1;
	}
	:global(.lap) ul {
		grid-template-columns: repeat(3, auto);
		justify-content: space-between;
		gap: 14px 22px;
		padding-right: 18px;
	}
</style>
