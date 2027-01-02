<!--
  ResultView: the card's result shown large (prototype `.vf`, pictures vis, tax, dinner).
  The holder has the card's shared element name (c-<id>) so the result glides from the timeline.
  It must not stand on what is inside: that is replaced when the answer has loaded, and the
  browser ends a running glide when its element goes away.
  Swipe left/right (or the side arrows on a laptop, or the arrow keys) steps to the next card:
  out .2 s, in .28 s. Holding the picture (420 ms) or pinching opens the halfway view. While a
  pen colour is picked the result is frozen and strokes go onto the ink layer above it.
  A small page or app runs in the existing sandboxed frame and stays usable until a pen is
  picked; the picture of a template stands there unfolded and scrolls; anything else is the
  picture the card has on the timeline, and a tap on it opens the result with all it has. A card
  without a picture shows the existing embed preview. Only the result stands here: the question and the words of
  the answer are in the chat.
-->
<script lang="ts">
	import EmbedReferencePreview from '@openmates/ui/src/components/embeds/EmbedReferencePreview.svelte';
	import ImageAuthenticityBadge from '@openmates/ui/src/components/embeds/images/ImageAuthenticityBadge.svelte';
	import InteractiveHtmlFrame from '@openmates/ui/src/components/embeds/code/InteractiveHtmlFrame.svelte';
	import { untrack, type Snippet } from 'svelte';
	import Glyph from '../core/Glyph.svelte';
	import { cardName, nav } from '../core/nav.svelte';
	import type { TimelineCard } from '../core/types';
	import InkLayer from '../draw/InkLayer.svelte';
	import type { CardResult } from './result';
	import type { InfoPicture as Info } from '../pictures/info/types';
	import InfoPicture from '../pictures/info/InfoPicture.svelte';
	import { hasPicture, pictureOf } from '../data/cardPictures.svelte';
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
		onGo,
		below = 0,
		corner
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
		/** A tall picture runs on this far below the room, behind the buttons. */
		below?: number;
		/** The chat button of a tall picture lies on it, in its corner; it stays there while the picture is scrolled. */
		corner?: Snippet;
	} = $props();

	const SWAP_MS = 190;

	let shift = $state(0);
	let moving = $state<'out' | 'in' | null>(null);
	let start: { x: number; y: number; id: number } | null = null;
	let swiping = false;

	const url = $derived(info ? undefined : card.picture?.url);
	/** A picture is seen whole, in its own shape; everything else in the shape of a card. */
	const itself = $derived(!!url && result?.kind === 'image' && result.embedId === card.picture?.embedId ? result : undefined);
	let naturalWidth = $state(0);
	let naturalHeight = $state(0);
	const shape = $derived(itself && naturalWidth && naturalHeight ? naturalWidth / naturalHeight : undefined);
	/** Its full size takes the place of the smaller file as soon as it is loaded. */
	let full = $state.raw<string>();
	$effect(() => {
		const load = itself?.full;
		if (!load) return;
		let left = false;
		let own: string | undefined;
		const show = async (): Promise<void> => {
			const address = URL.createObjectURL(await load());
			own = address;
			const image = new Image();
			image.src = address;
			await image.decode();
			if (!left) full = address;
		};
		show()
			.catch((error: unknown) => console.warn('[timeline] a picture could not be loaded in its full size', error))
			.finally(() => left && own && URL.revokeObjectURL(own));
		return () => {
			left = true;
			full = undefined;
			if (own) URL.revokeObjectURL(own);
		};
	});
	/** An entry of the picture opens as from the chat (EmbedOverlay). */
	const openEntry = (embedId: string): void => void document.dispatchEvent(new CustomEvent('embedfullscreen', { detail: { embedId, embedType: '' } }));
	/** The picture stands for its result: the document, the pattern, the code with all it has. */
	const pictured = $derived(hasPicture(card));
	const opens = $derived(pictured && result ? (pictureOf(card)?.embedId ?? result.embedId) : undefined);
	/** A finger that moved to the next card did not press this one. */
	let swiped = false;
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

	/** Between the end of a tall picture and the buttons below it. */
	const GAP = 8;
	/** Lengths of the fades and the line, from the approved drawing of the opened view (25 Dec). */
	const FADE_UP = 56;
	const FADE_DOWN = 140;
	const LINE_TOP = 16;
	const LINE_MS = 1100;
	let holder = $state<HTMLElement>();
	let viewHeight = $state(0);
	let picHeight = $state(0);
	let scrolled = $state(0);
	/** What of a tall picture is seen at once, down to the buttons. */
	const seen = $derived(Math.max(0, viewHeight - below - GAP));
	const more = $derived(Math.max(0, picHeight - seen));
	const left = $derived(Math.max(0, more - scrolled));
	/** 1 while there is more below, 0 at the end, where the picture stands with its round edge. */
	const fading = $derived(Math.min(1, left / FADE_DOWN));
	const track = $derived(Math.max(0, seen - 2 * LINE_TOP));
	const lineHeight = $derived(more > 1 ? Math.max(36, (track * seen) / picHeight) : 0);
	const lineAt = $derived(more > 1 ? LINE_TOP + (track - lineHeight) * Math.min(1, scrolled / more) : 0);
	let lineShown = $state(false);
	let lineTimer: ReturnType<typeof setTimeout> | undefined;
	function showLine(): void {
		clearTimeout(lineTimer);
		lineShown = true;
		lineTimer = setTimeout(() => (lineShown = false), LINE_MS);
	}
	/** Shown when there turns out to be more, and on every scroll. */
	$effect(() => {
		if (more > 1) untrack(showLine);
		return () => clearTimeout(lineTimer);
	});
	$effect(() => {
		void card.id;
		untrack(() => {
			if (holder) holder.scrollTop = 0;
			scrolled = 0;
		});
	});
	function scroll(): void {
		scrolled = Math.max(0, holder?.scrollTop ?? 0);
		if (info) showLine();
	}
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
		swiping = swiped = false;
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
		swiped = true;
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
		style:--shape={shape}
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
			bind:this={holder}
			bind:clientHeight={viewHeight}
			style:--up="{Math.min(FADE_UP, scrolled)}px"
			style:--down-from="{below + FADE_DOWN * fading}px"
			style:--down-to="{below - 15 * fading}px"
			style:--ip-room="{seen}px"
			style:--end="{below + GAP}px"
			onscroll={scroll}
		>
			{#if info}
				<div class="whole" bind:clientHeight={picHeight} style:--ip-corner={corner ? '74px' : undefined}><InfoPicture picture={info} size="large" onOpen={openEntry} /></div>
			{:else if url}
				<img
					class="pic"
					src={full ?? url}
					bind:naturalWidth
					bind:naturalHeight
					alt={card.title}
					data-shot-source
					draggable="false"
				/>
				{#if itself?.origin}<ImageAuthenticityBadge aiDetection={itself.origin} variant="fullscreen" />{/if}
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
			{:else if result && !pictured}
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
			{:else if pictured || !error}
				<!-- The picture the card has where it was tapped: until its result is here, or for good. -->
				<div class="first" role={loading ? 'status' : undefined} aria-label={loading ? S.loading : undefined} data-testid="tl-result-first"><CardPic {card} large />
					{#if opens}<button class="tap" aria-label={S.openResult} data-testid="tl-result-open" onclick={() => !swiped && openEntry(opens)}></button>{/if}
				</div>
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
		{#if info}
			<i class="line" class:shown={lineShown && more > 1} style:height="{lineHeight}px" style:top="{lineAt}px" aria-hidden="true" data-testid="tl-result-line"></i>
			{#if corner}<div class="corner" style:bottom="{viewHeight - Math.min(seen, picHeight - scrolled) + 10}px">{@render corner()}</div>{/if}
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
		width: min(100%, calc(100cqh * var(--shape, 1.6) + 24px));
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
	/*
	 * The picture of a template is as tall as its content and scrolls in the whole room, which reaches
	 * down behind the buttons (CardScreen .deep). It fades out below while there is more, and above once
	 * it is scrolled; at its end it stands clear above the buttons with its round edge.
	 */
	.qp.tall {
		position: relative;
		height: 100%;
		width: min(1100px, 100%);
	}
	.tall .ih {
		height: 100%;
		overflow: hidden auto;
		overscroll-behavior: contain;
		scrollbar-width: none;
		box-sizing: border-box;
		padding-bottom: var(--end);
		-webkit-mask: linear-gradient(transparent, black var(--up), black calc(100% - var(--down-from)), transparent calc(100% - var(--down-to)));
		mask: linear-gradient(transparent, black var(--up), black calc(100% - var(--down-from)), transparent calc(100% - var(--down-to)));
	}
	/* The picture has the round corners, not the window it scrolls in: that would cut through words. */
	.whole {
		border-radius: 28px;
	}
	.line {
		position: absolute;
		right: 3px;
		width: 5px;
		border-radius: 9px;
		background: color-mix(in srgb, var(--ink) 55%, transparent);
		opacity: 0;
		transition: opacity 0.4s;
		pointer-events: none;
	}
	.line.shown {
		opacity: 1;
		transition-duration: 0.12s;
	}
	.corner {
		position: absolute;
		right: 22px;
		z-index: 6;
	}
	.corner > :global(button) {
		width: 58px;
		height: 58px;
		box-shadow: 0 5px 16px #26346e40;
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
		aspect-ratio: var(--shape, 1.6);
		object-fit: cover;
		border-radius: 22px;
		box-shadow: inset 0 0 0 1px var(--line);
		user-select: none;
		-webkit-user-drag: none;
	}
	img.pic {
		background: var(--ground);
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
	.first {
		position: relative;
	}
	.tap {
		position: absolute;
		inset: 0;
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
	/* Without a free edge beside it the arrows would lie on the words of a tall picture and on its chat button; a swipe and the arrow keys step there. */
	@container (max-width: 1232px) {
		.tall ~ .chv {
			display: none;
		}
	}
	:global(.lap) .vf .qp:not(.tall) {
		width: min(800px, 100%, calc(100cqh * var(--shape, 1.6) + 24px));
	}
	/* The arrows end 88px from the side. */
	:global(.lap) .vf.beside .qp:not(.tall) {
		width: min(800px, calc(100% - 168px), calc(100cqh * var(--shape, 1.6) + 24px));
	}
	@media (prefers-reduced-motion: reduce) {
		.out,
		.in,
		.line {
			transition: none;
		}
	}
</style>
