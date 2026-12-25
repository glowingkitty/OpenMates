<!--
  Transcript: the message being spoken, one at a time (owner's decision of 24 December): in front
  the user's own picture or the OpenMates icon. Always two lines high, so the bar never jumps; a
  longer message shows its newest whole sentences or, after "…", its newest words (twoLines.ts). When the other side starts, its message takes the
  place of the old one with a soft change: the old one is gone before the new one shows. Text and icon as in the prototype's `.ln1`.
-->
<script lang="ts">
	import { fade } from 'svelte/transition';
	import ProfilePicture from '../settings/ProfilePicture.svelte';
	import { S } from './strings';
	import type { Said } from './transcript';
	import { beginAt, shownFrom, type Fits } from './twoLines';

	let { said, empty }: { said: Said | undefined; empty: string } = $props();

	const CHANGE_MS = 220;
	const ms = (): number => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : CHANGE_MS);

	/** Writes the part that fits; when the upper line leaves, the lower one glides up. */
	function newest(words: HTMLElement, text: string) {
		const lineHeight = (): number => parseFloat(getComputedStyle(words).lineHeight);
		const fits: Fits = (part, lines) => {
			words.textContent = part;
			return words.offsetHeight <= lines * lineHeight() + 1;
		};
		let before = text;
		let from = 0;
		function show(next: string): void {
			// Words heard again differently: begin anew, unless the hidden part is still the same.
			const kept = next.startsWith(before.slice(0, from)) ? from : 0;
			const begin = words.offsetWidth ? beginAt(next, kept, fits) : kept;
			words.textContent = shownFrom(next, begin);
			if (next !== before && begin > from) {
				words.animate([{ transform: `translateY(${lineHeight()}px)` }, { transform: 'none' }], { duration: ms(), easing: 'ease-out' });
			}
			before = next;
			from = begin;
		}
		words.textContent = text;
		// The first look, once the text has a size, and again when the width or the font changes.
		const sizes = new ResizeObserver(() => show(before));
		sizes.observe(words);
		return {
			update(next: string) {
				if (next !== before) show(next);
			},
			destroy() {
				sizes.disconnect();
			}
		};
	}
</script>

<div class="now">
	{#key said?.id}
		<div class="msg" in:fade={{ duration: ms() / 2, delay: ms() / 2 }} out:fade={{ duration: ms() / 2 }} data-testid={said ? 'tl-call-said' : undefined} data-ai={said?.ai}>
			{#if said}
				{#if said.ai}
					<img src="/favicon.svg" alt={S.saidByOpenMates} />
				{:else}
					<i role="img" aria-label={S.saidByYou}><ProfilePicture /></i>
				{/if}
			{/if}
			<div class="lines"><span use:newest={said?.text ?? empty}></span></div>
		</div>
	{/key}
</div>

<style>
	.now {
		position: relative;
		height: 47px;
	}
	.msg {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: flex-start;
		gap: 11px;
		font-size: 18px;
		line-height: 23.5px;
		font-weight: 500;
		color: var(--ink);
	}
	.lines {
		flex: 1;
		min-width: 0;
		height: 47px;
		overflow: hidden;
	}
	span {
		display: block;
		overflow-wrap: anywhere;
	}
	img,
	i {
		width: 25px;
		height: 25px;
		flex: none;
		border-radius: 7px;
		--av-size: 25px;
	}
	i {
		border-radius: 50%;
		font-style: normal;
	}
</style>
