<!--
  PrivateMarks: the soft ground of private details behind the words of the text field, and the small
  menu above a tapped one (version 13 additions, 2.2 and 2.4). It lies in the same box as the field,
  so the words, the caret and the draft are not touched.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import Glyph from '../core/Glyph.svelte';
	import { nav } from '../core/nav.svelte';
	import { callChanged, marked, neverHide, shareThisTime } from './privateDetails.svelte';
	import { S } from './strings';

	/** Width of the menu, its distance to the word and to the edge of the screen. */
	const WIDTH = 262;
	const GAP = 8;
	const EDGE = 12;

	let box = $state<HTMLElement>();
	let menu = $state<HTMLElement>();
	const open = $derived(marked.marks.find((m) => m.detail.start === marked.open && m.lines.length > 0));
	/** Above the first line of the word that is in view, in the middle of it, moved sideways where the screen ends. */
	const place = $derived.by(() => {
		if (!open || !box) return undefined;
		const at = box.getBoundingClientRect();
		const line = open.lines.find((l) => l.top + l.height / 2 > 0) ?? open.lines[0];
		const middle = line.left + line.width / 2 - WIDTH / 2;
		const [least, most] = [EDGE - at.left, innerWidth - EDGE - WIDTH - at.left];
		return { left: Math.max(least, Math.min(most, middle)), bottom: at.height - line.top + GAP };
	});

	$effect(() => {
		if (!open) return;
		const outside = (e: PointerEvent): void => {
			if (e.target instanceof Node && menu?.contains(e.target)) return;
			marked.open = null;
		};
		const escape = (e: KeyboardEvent): void => {
			if (e.key !== 'Escape') return;
			// Only the menu closes, not the field.
			e.preventDefault();
			e.stopPropagation();
			marked.open = null;
		};
		document.addEventListener('pointerdown', outside, true);
		document.addEventListener('keydown', escape, true);
		return () => {
			document.removeEventListener('pointerdown', outside, true);
			document.removeEventListener('keydown', escape, true);
		};
	});

	$effect(() => {
		void nav.inCall;
		untrack(callChanged);
	});

	/** The field keeps the focus, so the keyboard of a phone stays where it is. */
	const stay = (e: Event): void => e.preventDefault();
</script>

<div class="marks" bind:this={box} aria-hidden="true">
	{#each marked.marks as { detail, lines } (detail.start)}
		{#each lines as line, i (i)}
			<i
				class="private"
				class:open={marked.open === detail.start}
				style:left="{line.left}px"
				style:top="{line.top}px"
				style:width="{line.width}px"
				style:height="{line.height}px"
				data-testid="tl-private-mark"
				data-kind={detail.kind}
			></i>
		{/each}
	{/each}
</div>
{#if open && place}
	{@const detail = open.detail}
	<div class="private-menu" role="menu" bind:this={menu} style:left="{place.left}px" style:bottom="{place.bottom}px" data-testid="tl-private-menu">
		<button type="button" role="menuitem" onpointerdown={stay} onmousedown={stay} onclick={() => shareThisTime(detail)} data-testid="tl-private-share">
			<Glyph name="eye" size={21} />{S.private.share}
		</button>
		{#if detail.canNeverHide}
			<button type="button" role="menuitem" onpointerdown={stay} onmousedown={stay} onclick={() => neverHide(detail)} data-testid="tl-private-never">
				<Glyph name="ck" size={21} />{S.private.never[detail.kind]}
			</button>
		{/if}
	</div>
{/if}

<style>
	/* Values as drawn in the version 13 additions. */
	.marks {
		position: absolute;
		inset: 0;
		pointer-events: none;
		/* The ground reaches a little beyond the words; above and below it ends with the field. */
		clip-path: inset(0 -8px);
	}
	.private {
		position: absolute;
		box-sizing: content-box;
		/* Only 1px beside the word: a comma right after it stays off the ground and readable on dark. */
		margin: -1px -1px 0;
		padding: 1px 1px 2px;
		border-radius: 7px;
		background: #ffe9a6;
	}
	.private.open {
		background: #ffd76a;
		box-shadow: 0 0 0 2px var(--ink);
	}
	:global(::highlight(tl-private)) {
		color: #2b2410;
	}
	/* Without coloured words the ground lets them be read on dark. */
	@supports not selector(::highlight(tl-private)) {
		.private {
			background: color-mix(in srgb, #ffd76a 34%, transparent);
		}
	}
	.private-menu {
		position: absolute;
		z-index: 60;
		width: 262px;
		padding: 7px;
		border-radius: 22px;
		background: var(--card);
		box-shadow: 0 18px 50px rgba(20, 28, 60, 0.32);
	}
	.private-menu > button {
		display: flex;
		align-items: center;
		gap: 12px;
		width: 100%;
		min-height: 44px;
		padding: 12px 13px;
		font-size: 16px;
		font-weight: 500;
		color: var(--ink);
		text-align: left;
	}
	.private-menu > button + button {
		border-top: 1px solid var(--line);
	}
</style>
