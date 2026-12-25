<!--
  ResultView: the card's result shown large (prototype `.vf`, pictures vis, tax, dinner).
  The holder has the card's shared element name (c-<id>) so the result glides from the timeline.
  It must not stand on what is inside: that is replaced when the answer has loaded, and the
  browser ends a running glide when its element goes away.
  Swipe left/right (or the side arrows on a laptop, or the arrow keys) steps to the next card:
  out .2 s, in .28 s. Holding the picture (420 ms) or pinching opens the halfway view. While a
  pen colour is picked the result is frozen and strokes go onto the ink layer above it.
  A small page or app runs in the existing sandboxed frame and stays usable until a pen is
  picked; the picture of a template stands there unfolded and scrolls; other embeds are drawn by the existing embed preview. Without either, the picture the
  card has on the timeline is shown. Only the result stands here: the question and the words of
  the answer are in the chat.
-->
<script lang="ts">
	import EmbedReferencePreview from '@openmates/ui/src/components/embeds/EmbedReferencePreview.svelte';
	import InteractiveHtmlFrame from '@openmates/ui/src/components/embeds/code/InteractiveHtmlFrame.svelte';
	import Glyph from '../core/Glyph.svelte';
	import { cardName, nav } from '../core/nav.svelte';
	import type { TimelineCard } from '../core/types';
	import InkLayer from '../draw/InkLayer.svelte';
	import type { CardResult } from './result';
	import type { InfoPicture as Info } from '../pictures/info/types';
	import InfoPicture from '../pictures/info/InfoPicture.svelte';
	import CardPic from '../timeline/CardPic.svelte';
	import VideoResult from './VideoResult.svelte';
	import { S } from './strings';

	let {
		card,
		result,
		info,
		loading,
		error,
		onRetry,
		prevId,
		nextId,
		onGo
	}: {
		card: TimelineCard;
		result: CardResult | null;
		/** The picture of a template that the card shows; it goes before everything else. */
		info: Info | undefined;
		loading: boolean;
		error: string | null;
		/** Reads the chat again after it could not be loaded; undefined when that would change nothing. */
		onRetry: (() => void) | undefined;
		prevId: string | undefined;
		nextId: string | undefined;
		onGo: (id: string) => void;
	} = $props();

	const SWAP_MS = 190;

	let shift = $state(0);
	let moving = $state<'out' | 'in' | null>(null);
	let start: { x: number; y: number; id: number } | null = null;
	let swiping = false;

	const url = $derived(info ? undefined : card.picture?.url);
	/** An entry of the picture opens as from the chat (EmbedOverlay). */
	const openEntry = (embedId: string): void => void document.dispatchEvent(new CustomEvent('embedfullscreen', { detail: { embedId, embedType: '' } }));
	/** Words and controls keep clear of the side arrows; a picture may lie under them. */
	const beside = $derived.by(() => {
		const kind = result?.kind ?? card.result?.kind;
		return !!(prevId || nextId) && !!kind && kind !== 'image' && kind !== 'video';
	});
	/** Only a picture can be drawn on; a pen in the address of another result changes nothing. */
	const drawing = $derived(!!nav.pen && !!url);
	/** Width the existing embed preview is drawn for; it is scaled to the picture box. */
	const LEAF_WIDTH = 300;
	/** A written page is laid out as in the timeline (pictures/real/realPicture.ts) and scaled, so all of it is there on a phone too. */
	const PAGE = { width: 1024, height: 640 };
	let boxWidth = $state(0);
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

	function down(e: PointerEvent): void {
		if (drawing) return;
		// Two fingers spread the card (hold.svelte.ts); they never swipe it.
		if (!e.isPrimary) {
			start = null;
			return;
		}
		start = { x: e.clientX, y: e.clientY, id: e.pointerId };
		swiping = false;
	}

	function move(e: PointerEvent): void {
		if (!start || start.id !== e.pointerId) return;
		const dx = e.clientX - start.x;
		const dy = e.clientY - start.y;
		if (!swiping && Math.abs(dx) > 12 && Math.abs(dx) > 1.3 * Math.abs(dy)) swiping = true;
		if (swiping) shift = (dx / Math.max(1, window.innerWidth)) * 100;
	}

	function up(e: PointerEvent): void {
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

<div class="vf" class:beside data-testid="tl-result">
	<div
		class="qp sw"
		class:tall={info}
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
		<div
			class="ih tl-glide"
			class:frozen={drawing}
			data-testid="tl-result-holder"
			data-card-id={card.id}
			style:view-transition-name={cardName(card.id, 'open')}
		>
			{#if info}
				<InfoPicture picture={info} size="large" onOpen={openEntry} />
			{:else if url}
				<img
					class="pic"
					src={url}
					alt={card.title}
					data-shot-source
					draggable="false"
				/>
			{:else if result?.video}
				<div class="pic live">
					<VideoResult source={result.video} title={result.title || card.title} />
				</div>
			{:else if result?.html}
				<div class="pic live" bind:clientWidth={boxWidth} data-testid="tl-result-page">
					<div class="page" style:width="{PAGE.width}px" style:height="{PAGE.height}px" style:transform="scale({boxWidth / PAGE.width || 1})">
						<InteractiveHtmlFrame code={result.html} title={result.title || card.title} interactive />
					</div>
				</div>
			{:else if result}
				<div
					class="pic leaf"
					bind:clientWidth={boxWidth}
					data-testid="tl-result-embed"
				>
					<div style:width="{LEAF_WIDTH}px" style:transform="scale({boxWidth / LEAF_WIDTH || 1})">
						{#key result.embedId}
							<EmbedReferencePreview embedRef={result.embedId} embedId={result.embedId} />
						{/key}
					</div>
				</div>
			{:else if !error}
				<!-- The picture the card has where it was tapped: until its result is here, or for good. -->
				<div class="first" role={loading ? 'status' : undefined} aria-label={loading ? S.loading : undefined} data-testid="tl-result-first"><CardPic {card} /></div>
			{:else}
				<div class="pic none">
					<Glyph name="ch" size={34} />
					<b>{card.title}</b>
					<span role="alert" data-testid="tl-result-error">{error}</span>
					{#if onRetry}
						<button class="again" onpointerdown={(e) => e.stopPropagation()} onclick={onRetry} data-testid="tl-result-retry">{S.retry}</button>
					{/if}
				</div>
			{/if}
			{#if url}<InkLayer cardId={card.id} />{/if}
		</div>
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
	.again {
		background: var(--btn);
		color: var(--bi);
		border-radius: 16px;
		padding: 0 18px;
		min-height: 44px;
		font-weight: 600;
	}
	/* The picture of a template is as tall as its content and scrolls in the whole room. */
	.qp.tall {
		height: 100%;
		width: min(1100px, 100%);
	}
	.tall .ih {
		height: 100%;
		overflow: hidden auto;
		overscroll-behavior: contain;
		border-radius: 22px;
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
	.page,
	.leaf > div {
		transform-origin: 0 0;
	}
	.first :global(.pic) {
		width: 100%;
		aspect-ratio: 1.6;
		border-radius: 22px;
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
	:global(.lap) .vf .qp:not(.tall) {
		width: min(800px, 100%, calc(100cqh * 1.6 + 24px));
	}
	/* The arrows end 88px from the side. */
	:global(.lap) .vf.beside .qp:not(.tall) {
		width: min(800px, calc(100% - 168px), calc(100cqh * 1.6 + 24px));
	}
	@media (prefers-reduced-motion: reduce) {
		.out,
		.in {
			transition: none;
		}
	}
</style>
