<!--
  AnswerPlace: the place above an answer and the picture of that answer in it. The place is there,
  quiet and empty, from the first word on, so nothing moves when the picture arrives; looked for is
  it only once the answer is finished and the place is within a screen of the view. A picture that
  has been found stays, whatever is asked or answered later. The place the card opens into
  (`base`) shows the card's picture from the first moment and is covered when that one is not from
  this answer.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { fade } from 'svelte/transition';
	import { prefersReducedMotion } from 'svelte/motion';
	import type { CardPicture, TimelineCard } from '../core/types';
	import DrawnPic from '../pictures/DrawnPic.svelte';
	import { pictureOf } from '../data/cardPictures.svelte';
	import CardPic from '../timeline/CardPic.svelte';
	import { onlyWords } from './onlyWords';
	import { watchPreview } from './ownPreview';
	import { pictureOfAnswer, sameLook, type MadePicture } from './answerPicture';
	import type { ThreadMessage } from './thread.svelte';
	import { S } from './strings';

	let {
		card,
		message,
		base,
		newest,
		cardPicture,
		tint,
		pictured,
		waiting,
		names,
		tick,
		glideName,
		onOpen,
		onMade,
		onBare,
		el = $bindable()
	}: {
		card: TimelineCard;
		/** Undefined while the messages are not read yet. */
		message: ThreadMessage | undefined;
		base: boolean;
		newest: boolean;
		/** What the card shows on the timeline now. */
		cardPicture: CardPicture | undefined;
		tint: string;
		/** The page, map or chart of this answer that is left out of its words. */
		pictured: string | undefined;
		/** It is not known yet whether there is such a one. */
		waiting: boolean;
		/** Puts back what this chat hid from the AI. */
		names: (text: string) => string;
		/** Rises when an embed of this chat arrives; an incomplete picture is looked for again. */
		tick: number;
		glideName: string | undefined;
		/** Undefined: the card's own result. */
		onOpen: (made: MadePicture | undefined) => void;
		/** What the picture was made from (nothing for the words of the answer), and what it stands for. */
		onMade: (answerId: string, made: MadePicture) => void;
		/** Nothing but sentences was found in the answer: it needs no place. */
		onBare: (answerId: string) => void;
		el?: HTMLElement;
	} = $props();

	/**
	 * Kept here and not in `el`: a property nobody binds is read anew from the parent whenever the
	 * other ones change, so with the first streamed words it would be empty again.
	 */
	let own = $state<HTMLElement>();
	let near = $state(false);
	$effect(() => {
		const node = own;
		if (!node) return;
		const watch = new IntersectionObserver(
			(changes) => {
				if (!changes.some((c) => c.isIntersecting)) return;
				near = true;
				watch.disconnect();
			},
			{ root: node.closest('.th'), rootMargin: '100% 0px' }
		);
		watch.observe(node);
		return () => watch.disconnect();
	});

	let made = $state.raw<MadePicture | undefined>();
	/** Rises with every embed that arrives while something is still missing. */
	const again = $derived(made && !made.missing ? 0 : tick);
	$effect(() => {
		void again;
		const page = pictured;
		const finished = near && !waiting && message && !message.streaming && message.content ? message : undefined;
		if (!finished || untrack(() => made && !made.missing && (made.leaves || (made.opens ?? page) === page))) return;
		const looking = new AbortController();
		const from = untrack(() => ({ chatId: card.chatId ?? card.id, tint, title: card.title, pictured: page, names }));
		pictureOfAnswer(finished, from, looking.signal).then(
			(found) => {
				if (looking.signal.aborted) return found?.release();
				if (!found) return;
				onMade(finished.id, found);
				if (!found.missing && !found.opens && !found.stored && onlyWords(found.picture)) {
					found.release();
					return onBare(finished.id);
				}
				const before = made;
				if (before && sameLook(before.picture, found.picture)) {
					found.release();
					made = { ...found, picture: before.picture, release: before.release };
					return;
				}
				made = found;
				before?.release();
			},
			(error: unknown) => console.error('[timeline/chat] the picture of an answer could not be made', error)
		);
		return () => looking.abort();
	});
	$effect(() => () => untrack(() => made?.release()));

	/** A tap in the first moment, when it is not known yet what this answer made, waits for that and opens it. */
	const OPEN_AT_LATEST_MS = 1500;
	let early: ReturnType<typeof setTimeout> | undefined;
	function open(): void {
		clearTimeout(early);
		early = undefined;
		onOpen(made);
	}
	function tap(): void {
		if (made || message?.streaming) return open();
		early ??= setTimeout(open, OPEN_AT_LATEST_MS);
	}
	$effect(() => {
		if (made && early !== undefined) untrack(open);
	});
	$effect(() => () => clearTimeout(early));

	const picture = $derived(made?.picture);
	/** An app has no stored picture yet; the place waits quietly only while its preview really runs. */
	const app = $derived(picture?.kind === 'app' && !picture.url ? made?.from : undefined);
	let comes = $state(false);
	$effect(() => {
		comes = false;
		return app ? watchPreview(card.chatId ?? card.id, app, (now) => (comes = now)) : undefined;
	});
	/** The card shows this answer's own picture now, so the change to it is not seen. */
	const same = $derived(base && sameLook(cardPicture, picture));
	/** Without a picture, or with sentences alone, the card has only words to show; they never stand above an answer. */
	const shown = $derived(pictureOf(card));
	const notMine = $derived(base && !!message && onlyWords(shown) && !made?.stored);
	const drawn = $derived(picture?.drawn && { ...picture.drawn, tint });
	const duration = $derived(prefersReducedMotion.current ? 0 : 260);
</script>

<button
	class="place tl-glide"
	class:anchor={base}
	onclick={tap} data-testid={newest ? 'tl-chat-picture' : 'tl-answer-picture'}
	bind:this={
		() => own,
		(node) => {
			own = node;
			el = node;
		}
	}
	style:view-transition-name={glideName}
	aria-label={S.showResult}
	disabled={!base && !picture}
	data-answer={message?.id}
	data-made={picture ? (picture.url ? picture.kind : 'drawn') : undefined}
>
	{#if base}<CardPic {card} inChat />{/if}
	{#if notMine && !picture}<span class="layer quiet" data-testid="tl-picture-quiet"></span>{/if}
	<!-- On top even when both look the same: the card's own changes with the next question. -->
	{#if picture}
		{#key picture}
			<span class="layer" in:fade={{ duration: same ? 0 : duration }}>
				{#if picture.url}
					<span class="layer shot" class:page={['web_page', 'text', 'app'].includes(picture.kind)} class:ground={picture.kind === 'image'} style:background-image={`url("${picture.url}")`}></span>
					{#if picture.source}<span class="from">{picture.source}</span>{/if}
				{:else if drawn}<DrawnPic picture={drawn} chat={card.chatId} />{/if}
				{#if comes}<span class="layer quiet" data-testid="tl-app-comes"></span>{/if}
			</span>
		{/key}
	{/if}
</button>

<style>
	.place {
		display: block;
		width: 100%;
		aspect-ratio: 1.62;
		position: relative;
		overflow: hidden;
		padding: 0;
		border-radius: 16px;
		flex: none;
	}
	/* Above the picture: a line drawn on the button itself would lie under it. */
	.place::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: inherit;
		box-shadow: inset 0 0 0 1px var(--line);
		pointer-events: none;
	}
	.place > :global(.pic) {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		aspect-ratio: auto;
		border-radius: inherit;
	}
	.layer {
		position: absolute;
		inset: 0;
		border-radius: inherit;
		overflow: hidden;
		/* The sizes in a drawn picture follow its box. */
		container-type: size;
	}
	.quiet {
		background: var(--bg);
	}
	.shot {
		background: var(--card) center / cover;
	}
	.page {
		background-position: top;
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
</style>
