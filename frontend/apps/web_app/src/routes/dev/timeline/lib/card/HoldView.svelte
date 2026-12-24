<!--
  HoldView: the halfway view of a held or spread card (design picture "hold"): picture, icon with
  title and line, and the "done means" points, ticked only when they were really checked; without
  such points the first words of the newest answer. It grows out of the card's own place
  (hold.svelte.ts) and slides back when the finger lets go. It never takes a touch itself.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { ReadOnlyMessage } from '@repo/ui';
	import Glyph from '../core/Glyph.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import type { TimelineCard } from '../core/types';
	import CardPic from '../timeline/CardPic.svelte';
	import { hold, type Box } from './hold.svelte';

	let {
		card,
		icon,
		line,
		words
	}: {
		card: TimelineCard;
		icon: { icon?: string | null; category?: string | null } | null;
		line: string | undefined;
		/** First words of the newest answer: undefined while they are read, empty when there are none. */
		words: string | undefined;
	} = $props();

	let sheet: HTMLDivElement | undefined = $state();
	/** Where the picture lies in the halfway view. */
	let to = $state<Box | null>(null);
	/** After the first picture was drawn in the card's own place, movement may start. */
	let started = $state(false);
	let said: HTMLDivElement | undefined = $state();
	/** The answer goes on; its last visible line fades. */
	let cut = $state(false);

	const points = $derived(card.doneMeans ?? []);
	const grown = $derived(started ? hold.grown : 0);
	const place = $derived.by(() => {
		const from = hold.from;
		if (!from || !to) return undefined;
		const left = 1 - grown;
		const scale = 1 + (from.width / to.width - 1) * left;
		return `translate(${(from.left - to.left) * left}px, ${(from.top - to.top) * left}px) scale(${scale})`;
	});

	function measure(): void {
		const pic = sheet?.querySelector<HTMLElement>('.pic');
		if (!sheet || !pic) return;
		cut = !!said && said.scrollHeight > said.clientHeight + 2;
		// Without the running movement: the place in the layout, not the drawn one.
		const all = sheet.offsetParent?.getBoundingClientRect() ?? { left: 0, top: 0 };
		to = { left: all.left + sheet.offsetLeft + pic.offsetLeft, top: all.top + sheet.offsetTop + pic.offsetTop, width: pic.offsetWidth };
	}

	onMount(() => {
		measure();
		let frame = requestAnimationFrame(() => {
			frame = requestAnimationFrame(() => (started = true));
		});
		const resized = new ResizeObserver(measure);
		if (sheet) resized.observe(sheet);
		window.addEventListener('resize', measure);
		return () => {
			cancelAnimationFrame(frame);
			resized.disconnect();
			window.removeEventListener('resize', measure);
		};
	});
</script>

<div class="hold" class:gliding={hold.gliding && started} data-testid="tl-hold" data-grown={grown.toFixed(2)} role="status">
	<div class="veil2" style:opacity={grown}></div>
	<div
		class="o"
		bind:this={sheet}
		style:transform={place}
		style:transform-origin="{to && sheet ? `${to.left - sheet.offsetLeft}px ${to.top - sheet.offsetTop}px` : '0 0'}"
		style:visibility={to ? undefined : 'hidden'}
	>
		<div class="back" style:opacity={grown}></div>
		<div class="p" data-testid="tl-hold-picture"><CardPic {card} /></div>
		<div class="text" style:opacity={grown}>
			<div class="t2">
				{#if icon}<span data-testid="tl-hold-icon"><ProjectIcon icon={icon.icon} category={icon.category} /></span>{/if}
				<div class="n">
					<b>{card.title}</b>
					{#if line}<span>{line}</span>{/if}
				</div>
			</div>
			{#if points.length > 0}
				<div class="dm">
					{#each points as p (p.text)}
						<div>
							{#if p.checked}
								<span class="tick"><Glyph name="ck" size={13} width={3.2} /></span>
							{:else}
								<span class="op"></span>
							{/if}
							{p.text}
						</div>
					{/each}
				</div>
			{:else if words}
				<div class="w" class:cut bind:this={said} data-testid="tl-hold-words">
					<ReadOnlyMessage content={words} role="assistant" chatId={card.chatId ?? ''} />
				</div>
			{/if}
		</div>
	</div>
</div>

<style>
	.hold {
		position: fixed;
		inset: 0;
		z-index: 70;
		display: grid;
		place-items: center;
		padding: 14px;
		pointer-events: none;
	}
	.veil2 {
		position: absolute;
		inset: 0;
		background: color-mix(in srgb, var(--bg) 72%, transparent);
		-webkit-backdrop-filter: blur(3px);
		backdrop-filter: blur(3px);
	}
	.o {
		box-sizing: border-box;
		position: relative;
		max-width: 520px;
		width: 100%;
		padding: 9px;
		text-align: left;
		will-change: transform;
	}
	.back {
		position: absolute;
		inset: 0;
		background: var(--card);
		border-radius: 26px;
		box-shadow: var(--sh);
	}
	.p :global(.pic) {
		position: relative;
		box-sizing: border-box;
		width: 100%;
		margin: 0;
		aspect-ratio: 1.6;
		border-radius: 19px;
	}
	.text {
		position: relative;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
	}
	.gliding .o {
		transition: transform 0.55s cubic-bezier(0.2, 0.8, 0.2, 1);
	}
	.gliding .veil2,
	.gliding .back,
	.gliding .text {
		transition: opacity 0.3s cubic-bezier(0.2, 0.8, 0.2, 1);
	}
	.t2 {
		--pi-size: 34px;
		--pi-radius: 10px;
		display: flex;
		align-items: center;
		gap: 12px;
		margin-top: 8px;
		padding: 4px 6px 4px 8px;
	}
	.n {
		display: grid;
		min-width: 0;
	}
	.n b {
		font-weight: 600;
		font-size: 18px;
	}
	.n span {
		color: var(--mut);
		font-size: 14px;
	}
	.w {
		--font-weight-p: 400;
		max-height: 4.5em;
		overflow: hidden;
		padding: 0 8px;
		margin: 6px 0 8px;
		line-height: 1.5;
	}
	.w.cut {
		-webkit-mask-image: linear-gradient(#000 60%, transparent);
		mask-image: linear-gradient(#000 60%, transparent);
	}
	/* The app keeps two lines free in every text area; the card ends below its last line. */
	.w :global(.ProseMirror) {
		min-height: 0;
	}
	.dm {
		display: grid;
		gap: 10px;
		padding: 6px 12px 14px;
	}
	.dm div {
		display: flex;
		gap: 10px;
		align-items: center;
	}
	.tick,
	.op {
		box-sizing: border-box;
		width: 20px;
		height: 20px;
		border-radius: 50%;
		flex: none;
	}
	.tick {
		background: var(--okb);
		color: var(--ok);
		display: grid;
		place-items: center;
	}
	.op {
		border: 2px solid var(--mut);
	}
	/* Its place stays empty until it has slid back, whatever the list says about past cards. */
	:global(.tl-root [data-lifted]) {
		opacity: 0 !important;
	}
	/* A long press must reach the card instead of selecting its words or opening Safari's menu. */
	:global(.tl-root [data-testid='tl-card'][data-card-id]),
	:global(.tl-root [data-testid='tl-result-holder'] img) {
		-webkit-touch-callout: none;
		-webkit-user-select: none;
		user-select: none;
	}
	@media (prefers-reduced-motion: reduce) {
		.gliding .o,
		.gliding .veil2,
		.gliding .back,
		.gliding .text {
			transition: none;
		}
	}
</style>
