<!--
  NextStrip: the next plan above the input (prototype `peek`): its picture, time and title, a line
  below, and how many more there are. A tap opens it, "+2" goes to Next in the list. It folds away
  once Next is well in view. Without a plan it is not there.
-->
<script lang="ts">
	import type { TimelineCard } from '../core/types';
	import CardPic from './CardPic.svelte';
	import { nearScreen } from '../data/cardPictures.svelte';
	import DrawnPic from '../pictures/DrawnPic.svelte';
	import { openPlan } from './openPlan';
	import { titlePicture } from './smallPicture';

	let { cards, folded, toNext }: { cards: TimelineCard[]; folded: boolean; toNext: () => void } = $props();

	const first = $derived(cards[0]);
	const title = $derived(first && titlePicture(first));
	const more = $derived(cards.length - 1);
	const line = $derived(first?.line ?? first?.origin);
</script>

{#if first}
	<div class="room" class:folded>
		<div class="strip" inert={folded} data-testid="tl-next-strip" data-card={first.id} data-folded={folded}>
			<button class="go" onclick={() => (openPlan(first) ?? toNext)()} data-testid="tl-next-strip-open">
				{#if title}
					<span class="pic" data-testid="tl-card-pic" use:nearScreen={first}><DrawnPic picture={title} chat={first.chatId} /></span>
				{:else}
					<CardPic card={first} />
				{/if}
				<span class="words">
					<b>{first.when} {first.title}</b>
					{#if line}<span class="line">{line}</span>{/if}
				</span>
			</button>
			{#if more > 0}
				<button class="more" aria-label="Show all that comes next" onclick={toNext} data-testid="tl-next-strip-more">+{more}</button>
			{/if}
		</div>
	</div>
{/if}

<style>
	/* The list gets the room at once, the strip itself only fades: nothing is laid out while it moves. */
	.room {
		flex: none;
		position: relative;
		z-index: 4;
		height: 64px;
		width: calc(100% - 24px);
		margin: 0 auto;
	}
	:global(.tl-root.lap) .room {
		width: min(828px, 100% - 24px);
	}
	.room.folded {
		height: 0;
	}
	.strip {
		position: absolute;
		inset: auto 0 0;
		height: 64px;
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 7px 14px 7px 7px;
		border-radius: 20px;
		background: var(--tl-strip);
		box-shadow: var(--tl-strip-sh);
	}
	.folded .strip {
		opacity: 0;
		transform: translateY(12px);
	}
	@media (prefers-reduced-motion: no-preference) {
		.strip {
			transition:
				opacity 0.25s,
				transform 0.35s;
		}
	}
	.go {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 12px;
		text-align: left;
	}
	.go > :global(.pic) {
		width: 80px;
		border-radius: 14px;
	}
	.words {
		min-width: 0;
	}
	b,
	.line {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	b {
		font-weight: 600;
	}
	.line {
		color: var(--mut);
		font-size: 14px;
	}
	.more {
		flex: none;
		display: grid;
		place-items: center;
		height: 44px;
		min-width: 48px;
		border-radius: 22px;
		background: var(--btn);
		color: var(--bi);
		font-weight: 600;
		font-size: 15px;
	}
</style>
