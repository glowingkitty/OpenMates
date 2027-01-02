<!--
  CardPic: the picture of a timeline card, everywhere a card is listed. Every chat has one
  (data/cardPictures.svelte.ts), or the person's first message as a bubble while it has none. While
  an answer is made, and until its picture is there, the card shows the question it answers. A
  kept picture stands there at once; one that has to be made first fades in at the same place and
  size. The title never stands there: it is in the line below. An entry without a
  chat and a chat without any words show the symbol of where they come from.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { fade } from 'svelte/transition';
	import { prefersReducedMotion } from 'svelte/motion';
	import type { TimelineCard } from '../core/types';
	import Glyph from '../core/Glyph.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import { sharpPicture, type SharpPicture } from '../data/sharpPicture';
	import { isMadeNow, isWordless, messageOf, nearScreen, pictureOf, questionNow } from '../data/cardPictures.svelte';
	import DrawnPic from '../pictures/DrawnPic.svelte';
	import MessageBubble from '../pictures/MessageBubble.svelte';

	/** `inChat`: above an answer in the opened chat, where the question stands in the chat itself. `large`: from side to side of the opened card. */
	let { card, inChat = false, large = false }: { card: TimelineCard; inChat?: boolean; large?: boolean } = $props();
	const question = $derived(inChat ? undefined : questionNow(card));
	const picture = $derived(question ? undefined : pictureOf(card));
	/** The opened card shows the picture itself as soon as it is loaded, not the small copy kept for the timeline. */
	let sharp = $state.raw<SharpPicture>();
	const copy = $derived(large ? picture?.url : undefined);
	const chatId = $derived(card.chatId);
	$effect(() => {
		if (!copy || !chatId) return;
		const small = untrack(() => picture);
		if (!small) return;
		let left = false;
		sharpPicture(chatId, small).then(
			(found) => {
				if (left) found?.release();
				else sharp = found;
			},
			(error: unknown) => console.warn('[timeline] The opened picture of a card could not be loaded in full', error)
		);
		return () => {
			left = true;
			const was = untrack(() => sharp);
			sharp = undefined;
			was?.release();
		};
	});
	const address = $derived(sharp?.url ?? picture?.url);
	const look = $derived(card.project);
	const message = $derived(question ?? messageOf(card));
	const symbol = $derived(!picture && !message && (!card.chatId || isWordless(card.chatId)));
	const drawn = $derived(picture?.url ? undefined : picture?.drawn);
	/** Changes when another picture takes the place, not when its colour does. */
	const shownKey = $derived(
		address ?? message ?? (drawn ? JSON.stringify([drawn.info, drawn.layout, drawn.heading, drawn.figure, drawn.code, drawn.rows]) : '')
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
					<span class="shot" class:page class:ground={picture.kind === 'image'} data-testid="tl-card-shot" style:background-image={`url("${address}")`}></span>
					{#if picture.source}<span class="from" data-testid="tl-card-pic-source">{picture.source}</span>{/if}
				{:else if message}
					<MessageBubble from="me" words={message} />
				{:else if drawn}
					<DrawnPic picture={drawn} chat={card.chatId} labelled={!!(card.when || card.forYouKind)} />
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
	.ground {
		background-color: var(--ground);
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
