<!--
  ResultView: the card's result shown large (prototype `.vf`, pictures vis, tax, dinner).
  The picture keeps the card's shared element name (c-<id>) so it glides from the timeline.
  Swipe left/right (or the side arrows on a laptop, or the arrow keys) steps to the next card:
  out .2 s, in .28 s. Holding the picture (420 ms) or pinching opens the halfway view. While a
  pen colour is picked the result is frozen and strokes go onto the ink layer above it.
  A small page or app runs in the existing sandboxed frame and stays usable until a pen is
  picked; other embeds are drawn by the existing embed preview. Without a result the answer's
  own words are shown; without any answer the card's title. Nothing is invented.
-->
<script lang="ts">
	import { ReadOnlyMessage } from '@repo/ui';
	import EmbedReferencePreview from '@openmates/ui/src/components/embeds/EmbedReferencePreview.svelte';
	import InteractiveHtmlFrame from '@openmates/ui/src/components/embeds/code/InteractiveHtmlFrame.svelte';
	import Glyph from '../core/Glyph.svelte';
	import { nav } from '../core/nav.svelte';
	import type { TimelineCard } from '../core/types';
	import InkLayer from '../draw/InkLayer.svelte';
	import type { CardResult } from './result';
	import VideoResult from './VideoResult.svelte';
	import { S } from './strings';

	let {
		card,
		result,
		answer,
		loading,
		error,
		prevId,
		nextId,
		details = true,
		onGo,
		onHold
	}: {
		card: TimelineCard;
		result: CardResult | null;
		/** Words of the newest answer, for chats without a result. */
		answer: string | undefined;
		loading: boolean;
		error: string | null;
		prevId: string | undefined;
		nextId: string | undefined;
		/** Off while the chat with the same words stands next to it. */
		details?: boolean;
		onGo: (id: string) => void;
		onHold: () => void;
	} = $props();

	const SWAP_MS = 190;
	const HOLD_MS = 420;

	let shift = $state(0);
	let moving = $state<'out' | 'in' | null>(null);
	let start: { x: number; y: number; id: number } | null = null;
	let swiping = false;
	let holdTimer: ReturnType<typeof setTimeout> | undefined;
	const touches = new Set<number>();

	const url = $derived(card.picture?.url);
	/** Only a picture can be drawn on; a pen in the address of another result changes nothing. */
	const drawing = $derived(!!nav.pen && !!url);
	/** Width the existing embed preview is drawn for; it is scaled to the picture box. */
	const LEAF_WIDTH = 300;
	let boxWidth = $state(0);
	const words = $derived(!url && !result ? answer : undefined);
	const below = $derived(details && (url || result) ? result?.details : undefined);
	const heading = $derived(result?.title && result.title !== card.title ? result.title : undefined);
	const reduced = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

	export function step(d: 1 | -1): void {
		const id = d > 0 ? nextId : prevId;
		if (!id || moving || drawing) return;
		if (reduced()) return onGo(id);
		moving = 'out';
		shift = -d * 105;
		setTimeout(() => {
			onGo(id);
			moving = null;
			shift = d * 105;
			requestAnimationFrame(() =>
				requestAnimationFrame(() => {
					moving = 'in';
					shift = 0;
				})
			);
		}, SWAP_MS);
	}

	function cancelHold(): void {
		clearTimeout(holdTimer);
		holdTimer = undefined;
	}

	function down(e: PointerEvent): void {
		if (drawing) return;
		touches.add(e.pointerId);
		if (touches.size === 2) {
			cancelHold();
			onHold();
			return;
		}
		start = { x: e.clientX, y: e.clientY, id: e.pointerId };
		swiping = false;
		holdTimer = setTimeout(() => {
			holdTimer = undefined;
			start = null;
			onHold();
		}, HOLD_MS);
	}

	function move(e: PointerEvent): void {
		if (!start || start.id !== e.pointerId) return;
		const dx = e.clientX - start.x;
		const dy = e.clientY - start.y;
		if (Math.abs(dx) > 8 || Math.abs(dy) > 8) cancelHold();
		if (!swiping && Math.abs(dx) > 12 && Math.abs(dx) > 1.3 * Math.abs(dy)) swiping = true;
		if (swiping) shift = (dx / Math.max(1, window.innerWidth)) * 100;
	}

	function up(e: PointerEvent): void {
		touches.delete(e.pointerId);
		cancelHold();
		if (!start || start.id !== e.pointerId) return;
		const dx = e.clientX - start.x;
		start = null;
		if (!swiping) return;
		swiping = false;
		const d = dx < -60 ? 1 : dx > 60 ? -1 : 0;
		if (d && (d > 0 ? nextId : prevId)) step(d);
		else {
			moving = 'in';
			shift = 0;
		}
	}

	function key(e: KeyboardEvent): void {
		if (nav.typing || drawing || e.defaultPrevented) return;
		const t = e.target as HTMLElement | null;
		if (t?.closest('input, textarea, [contenteditable="true"]')) return;
		if (e.key === 'ArrowRight') step(1);
		else if (e.key === 'ArrowLeft') step(-1);
	}
</script>

<svelte:window onkeydown={key} />

<div class="vf" class:long={!!below} data-testid="tl-result">
	<div
		class="qp sw"
		class:out={moving === 'out'}
		class:in={moving === 'in'}
		style:transform="translateX({shift}%)"
		ontransitionend={() => (moving = null)}
		onpointerdown={down}
		onpointermove={move}
		onpointerup={up}
		onpointercancel={up}
		role="presentation"
	>
		<div class="ih" class:frozen={drawing} data-testid="tl-result-holder" data-card-id={card.id}>
			{#if url}
				<img
					class="pic"
					src={url}
					alt={card.title}
					data-shot-source
					draggable="false"
					style:view-transition-name="c-{card.id}"
				/>
			{:else if result?.video}
				<div class="pic live" style:view-transition-name="c-{card.id}">
					<VideoResult source={result.video} title={result.title || card.title} />
				</div>
			{:else if result?.html}
				<div class="pic live" data-testid="tl-result-page" style:view-transition-name="c-{card.id}">
					<InteractiveHtmlFrame code={result.html} title={result.title || card.title} interactive />
				</div>
			{:else if result}
				<div
					class="pic leaf"
					bind:clientWidth={boxWidth}
					data-testid="tl-result-embed"
					style:view-transition-name="c-{card.id}"
				>
					<div style:width="{LEAF_WIDTH}px" style:transform="scale({boxWidth / LEAF_WIDTH || 1})">
						{#key result.embedId}
							<EmbedReferencePreview embedRef={result.embedId} embedId={result.embedId} />
						{/key}
					</div>
				</div>
			{:else if words}
				<div class="words" data-testid="tl-result-words" style:view-transition-name="c-{card.id}">
					<ReadOnlyMessage content={words} role="assistant" chatId={card.chatId ?? ''} selectable />
				</div>
			{:else}
				<div class="pic none" style:view-transition-name="c-{card.id}">
					<Glyph name="ch" size={34} />
					<b>{card.title}</b>
					{#if error}<span role="alert">{error}</span>{:else if loading}<span>{S.loading}</span>{/if}
				</div>
			{/if}
			{#if url}<InkLayer cardId={card.id} />{/if}
		</div>
		{#if below}
			<div class="det" data-testid="tl-result-details">
				{#if heading}<h1>{heading}</h1>{/if}
				<ReadOnlyMessage content={below} role="assistant" chatId={card.chatId ?? ''} selectable />
			</div>
		{/if}
	</div>
	{#if nav.device === 'laptop'}
		{#if prevId}
			<button class="chv l" aria-label={S.previous} data-testid="tl-step-prev" onclick={() => step(-1)}
				><Glyph name="cl" size={26} width={2.4} /></button
			>
		{/if}
		{#if nextId}
			<button class="chv r" aria-label={S.next} data-testid="tl-step-next" onclick={() => step(1)}
				><Glyph name="cr" size={26} width={2.4} /></button
			>
		{/if}
	{/if}
</div>

<style>
	.vf {
		/* The app sets its paragraphs heavier; here words have the normal weight. */
		--font-weight-p: 400;
		flex: 1;
		display: flex;
		flex-direction: column;
		justify-content: center;
		padding: 0;
		position: relative;
		min-height: 0;
		container-type: size;
	}
	/* The picture keeps its shape and always fits between the title and the buttons. */
	.qp {
		display: block;
		box-sizing: border-box;
		width: min(100%, calc(100cqh * 1.6 + 24px));
		margin: 0 auto;
		padding: 0 12px;
	}
	/* With words below, the picture stands at the top and everything scrolls together. */
	.long {
		justify-content: flex-start;
		overflow-y: auto;
		scrollbar-width: none;
	}
	.long .qp {
		flex: none;
		width: min(100%, calc(66cqh * 1.6 + 24px));
	}
	.det {
		padding: 18px 10px 24px;
		color: var(--mut);
		font-size: 16.5px;
		line-height: 1.5;
	}
	.det h1 {
		margin: 0 0 8px;
		color: var(--ink);
		font-size: 24px;
		font-weight: 700;
		line-height: 1.18;
		text-wrap: balance;
	}
	.sw {
		touch-action: pan-y;
	}
	.out {
		transition: transform 0.2s ease-in;
	}
	.in {
		transition: transform 0.28s cubic-bezier(0.2, 0.8, 0.2, 1);
	}
	.ih {
		position: relative;
		display: block;
	}
	.frozen {
		touch-action: none;
		cursor: crosshair;
		outline: 3px solid var(--main-b);
		outline-offset: 4px;
		border-radius: 22px;
	}
	.pic {
		display: block;
		width: 100%;
		aspect-ratio: 1.6;
		object-fit: cover;
		border-radius: 22px;
		box-shadow: inset 0 0 0 1px var(--line);
		user-select: none;
		-webkit-user-drag: none;
	}
	.live {
		overflow: hidden;
		background: var(--card);
	}
	.leaf {
		overflow: hidden auto;
		background: var(--card);
	}
	.leaf > div {
		transform-origin: 0 0;
	}
	.words {
		box-sizing: border-box;
		max-height: 100cqh;
		overflow-y: auto;
		background: var(--card);
		border-radius: 22px;
		box-shadow: inset 0 0 0 1px var(--line);
		padding: 18px 20px;
		line-height: 1.5;
		scrollbar-width: none;
	}
	.none {
		display: grid;
		place-content: center;
		justify-items: center;
		gap: 12px;
		background: var(--card);
		color: var(--mut);
		text-align: center;
		padding: 0 24px;
		box-sizing: border-box;
	}
	.none b {
		color: var(--ink);
		font-size: 19px;
		font-weight: 600;
	}
	.chv {
		position: absolute;
		top: 44%;
		width: 54px;
		height: 54px;
		border-radius: 50%;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
		z-index: 5;
	}
	.chv.l {
		left: 34px;
	}
	.chv.r {
		right: 34px;
	}
	:global(.lap) .vf .qp {
		width: min(800px, 100%, calc(100cqh * 1.6 + 24px));
	}
	/* Words have no shape to keep: a low screen shortens them, never narrows them. */
	:global(.lap) .vf .qp:has(.words) {
		width: min(800px, 100%);
	}
	:global(.lap) .vf.long .qp {
		width: min(800px, 100%, calc(66cqh * 1.6 + 24px));
	}
	@media (prefers-reduced-motion: reduce) {
		.out,
		.in {
			transition: none;
		}
	}
</style>
