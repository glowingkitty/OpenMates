<!--
  ShareFrame: the frame of the share sheet: from below on a phone, in the middle on a tablet or
  laptop. Title and switch stay at the top, the buttons at the bottom; only the middle scrolls,
  and it fades out where there is more of it.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import Glyph from '../core/Glyph.svelte';
	import ShareIcon from './ShareIcon.svelte';
	import type { ShareWords } from './words';

	let {
		title,
		words,
		back,
		onClose,
		top,
		children,
		bottom
	}: {
		title: string;
		words: ShareWords;
		/** Set on a page of one option: goes back to the sheet. */
		back: (() => void) | undefined;
		onClose: () => void;
		top: Snippet | undefined;
		children: Snippet;
		bottom: Snippet | undefined;
	} = $props();

	let middle = $state<HTMLElement>();
	let inner = $state<HTMLElement>();
	let above = $state(false);
	let below = $state(false);
	function look(): void {
		if (!middle) return;
		above = middle.scrollTop > 2;
		below = middle.scrollHeight - middle.clientHeight - middle.scrollTop > 2;
	}
	$effect(() => {
		if (!middle || !inner) return;
		const watch = new ResizeObserver(look);
		watch.observe(middle);
		watch.observe(inner);
		return () => watch.disconnect();
	});

	/** Height an open keyboard takes, so that the buttons stand above it. */
	let keys = $state(0);
	$effect(() => {
		const view = window.visualViewport;
		if (!view) return;
		const measure = (): void => {
			keys = view.scale > 1.01 ? 0 : Math.max(0, Math.round(window.innerHeight - view.height - view.offsetTop));
		};
		measure();
		view.addEventListener('resize', measure);
		view.addEventListener('scroll', measure);
		return () => {
			view.removeEventListener('resize', measure);
			view.removeEventListener('scroll', measure);
		};
	});

	let el = $state<HTMLElement>();
	$effect(() => el?.focus({ preventScroll: true }));
</script>

<!-- Its class gives the card its place above the three buttons (Sheet.svelte): shade and sheet lie over them. -->
<button class="sveil" aria-label={words.close} data-testid="tl-share-veil" onclick={onClose}></button>
<div
	class="shsheet"
	style:--keys="{keys}px"
	role="dialog"
	aria-modal="true"
	aria-label={title}
	tabindex="-1"
	bind:this={el}
	data-testid="tl-share-sheet"
>
	<div class="shtop">
		<header>
			<b>
				{#if back}<button class="bk" aria-label={words.back} data-testid="tl-share-back" onclick={back}><Glyph name="cl" size={22} /></button>
				{:else}<ShareIcon name={title === words.shared ? 'check' : 'share'} />{/if}
				{title}
			</b>
			<button class="x" aria-label={words.close} data-testid="tl-share-close" onclick={onClose}><Glyph name="x" size={22} /></button>
		</header>
		{@render top?.()}
		<span class="fade down" class:on={above} aria-hidden="true"></span>
	</div>
	<div class="shmid" bind:this={middle} onscroll={look} data-testid="tl-share-middle">
		<div class="inner" bind:this={inner}>{@render children()}</div>
	</div>
	{#if bottom}
		<div class="shend">
			<span class="fade up" class:on={below} aria-hidden="true"></span>
			{@render bottom()}
		</div>
	{/if}
</div>

<style>
	.sveil {
		position: fixed;
		inset: 0;
		z-index: 39;
		background: var(--veil);
	}
	:global(.card.card:has(> .sveil)) {
		z-index: 24;
	}
	.shsheet {
		position: fixed;
		inset: auto 0 var(--keys) 0;
		z-index: 40;
		display: flex;
		flex-direction: column;
		max-height: min(86dvh, calc(100dvh - var(--keys)));
		border-radius: 28px 28px 0 0;
		background: var(--card);
		color: var(--ink);
		box-shadow: var(--sh);
		overflow: hidden;
		outline: none;
	}
	:global(.lap) .shsheet {
		inset: 50% auto auto 50%;
		width: 460px;
		max-width: calc(100% - 32px);
		transform: translate(-50%, -50%);
		border-radius: 28px;
	}
	.shtop {
		position: relative;
		z-index: 1;
		flex: none;
		padding: 18px 18px 14px;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 0 4px;
	}
	b {
		display: flex;
		align-items: center;
		gap: 10px;
		font-weight: 600;
		font-size: 20px;
	}
	.x,
	.bk {
		flex: none;
		width: 44px;
		height: 44px;
		border-radius: 22px;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
	}
	.shmid {
		flex: 1 1 auto;
		min-height: 0;
		overflow: hidden auto;
		overscroll-behavior: contain;
		padding: 0 18px;
	}
	.inner {
		padding: 2px 0 14px;
	}
	.shend {
		position: relative;
		z-index: 1;
		flex: none;
		padding: 10px 18px calc(18px + env(safe-area-inset-bottom, 0px));
	}
	.fade {
		position: absolute;
		inset-inline: 0;
		pointer-events: none;
		opacity: 0;
		transition: opacity 0.18s;
	}
	.fade.on {
		opacity: 1;
	}
	.down {
		top: 100%;
		height: 44px;
		background: linear-gradient(var(--card), transparent);
	}
	.up {
		bottom: 100%;
		height: 64px;
		background: linear-gradient(transparent, var(--card));
	}
	@media (prefers-reduced-motion: reduce) {
		.fade {
			transition: none;
		}
	}
</style>
