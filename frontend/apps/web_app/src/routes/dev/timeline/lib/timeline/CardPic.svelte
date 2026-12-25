<!--
  CardPic: the picture of a timeline card, everywhere a card is listed. Every chat has one
  (data/cardPictures.svelte.ts), or the person's first message as a bubble while it has none. A
  kept picture stands there at once; one that has to be made first fades in at the same place and
  size. The title stands there only when a chat has no message with words. Only
  an entry without a chat and without a picture shows the symbol of where it comes from.
-->
<script lang="ts">
	import { fade } from 'svelte/transition';
	import { prefersReducedMotion } from 'svelte/motion';
	import type { TimelineCard } from '../core/types';
	import Glyph from '../core/Glyph.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import { isMadeNow, messageOf, nearScreen, pictureOf, titleStandsIn } from '../data/cardPictures.svelte';
	import { questionPicture } from '../pictures/answer/answerPicture';
	import DrawnPic from '../pictures/DrawnPic.svelte';
	import MessageBubble from '../pictures/MessageBubble.svelte';

	let { card }: { card: TimelineCard } = $props();
	const picture = $derived(pictureOf(card));
	const symbol = $derived(!card.chatId && !picture);
	const look = $derived(card.project);
	const message = $derived(messageOf(card));
	const title = $derived(
		card.chatId && !picture && !message && titleStandsIn(card.chatId) ? questionPicture(card.title, card.chatId) : undefined
	);
	const drawn = $derived(picture?.url ? undefined : (picture?.drawn ?? title));
	/** Changes when another picture takes the place, not when its colour does. */
	const shownKey = $derived(
		picture?.url ?? message ?? (drawn ? JSON.stringify([drawn.info, drawn.layout, drawn.heading, drawn.figure, drawn.code, drawn.rows]) : '')
	);
	const duration = $derived(prefersReducedMotion.current ? 0 : 260);
	const madeNow = $derived(!!card.chatId && isMadeNow(card.chatId));
	/** A picture stood here before, so another one takes its place softly. */
	let filled = false;
	$effect(() => {
		filled ||= !!(picture ?? message);
	});
	/** A kept picture stands there at once: nothing stood there before it. */
	const softly = () => ({ duration: madeNow || filled ? duration : 0 });
	/** Pages start at the top; pictures and maps are seen from their middle. */
	const page = $derived(!!picture && ['text', 'web_page', 'app'].includes(picture.kind));
	/** A reminder has its bell below: Glyph has none. */
	const SYMBOL: Record<Exclude<TimelineCard['source'], 'reminder'>, string> = {
		chat: 'ch',
		workflow_run: 'wf',
		task: 'ta',
		appointment: 'dt',
		suggestion: 'sp2'
	};
</script>

<span
	class="pic"
	class:none={symbol}
	data-testid="tl-card-pic"
	data-picture={picture?.url ? picture.kind : picture?.drawn ? 'drawn' : message ? 'message' : undefined}
	data-drawn={picture?.url ? undefined : (picture?.drawn?.info?.template ?? picture?.drawn?.layout)}
	use:nearScreen={card}
>
	{#if symbol}
		{#if look}
			<ProjectIcon icon={look.icon} category={look.category} />
		{:else}
			<span class="gl" data-symbol={card.source}>
				{#if card.source === 'reminder'}
					<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 16V11a6 6 0 0112 0v5l2 2H4zM10 21h4" /></svg>
				{:else}
					<Glyph name={SYMBOL[card.source]} size={30} />
				{/if}
			</span>
		{/if}
	{:else}
		{#key shownKey}
			<span class="layer" in:fade={softly()} out:fade={{ ...softly(), delay: softly().duration / 2 }}>
				{#if picture?.url}
					<span class="shot" class:page style:background-image={`url("${picture.url}")`}></span>
					{#if picture.source}<span class="from" data-testid="tl-card-pic-source">{picture.source}</span>{/if}
				{:else if message}
					<MessageBubble words={message} />
				{:else if drawn}
					<DrawnPic picture={drawn} chat={card.chatId} late={!picture} read labelled={!!(card.when || card.forYouKind)} />
				{/if}
			</span>
		{/key}
	{/if}
</span>

<style>
	.layer,
	.shot {
		position: absolute;
		inset: 0;
		border-radius: inherit;
	}
	.shot {
		background-size: cover;
		background-position: center;
	}
	.from {
		position: absolute;
		left: 8px;
		bottom: 8px;
		max-width: calc(100% - 16px);
		padding: 2px 7px;
		border-radius: 8px;
		background: oklch(0.2 0.01 270 / 0.62);
		color: oklch(1 0 0);
		font-size: 11px;
		line-height: 1.4;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.page {
		background-position: top;
	}
</style>
