<!--
  SettingCard: one picture card of the start page: the picture (snippet), below it the icon, the
  title of the page it opens and one line with the real state. A card without a working page draws
  nothing.
-->
<script lang="ts">
	import { getContext, type Snippet } from 'svelte';
	import Glyph from '../core/Glyph.svelte';
	import { findOwnPage } from './pageList';
	import { PAGES } from './pages/list';
	import { openPage } from './place.svelte';

	let { id, line, tint, picture }: { id: string; /** Ground of the picture; none = like a card. */ tint?: string; /** Empty when the state is not known. */ line?: string; picture: Snippet } = $props();

	const page = $derived(findOwnPage(PAGES, id));
	const shown = getContext<(() => string | undefined) | undefined>('tl-settings-shown');
	const current = $derived(shown?.() === id);
</script>

{#if page}
	<button class="c" aria-current={current || undefined} data-testid="tl-set-card" data-card={id} onclick={() => openPage(page.id)}>
		<span class="sp" style:--sp={tint}>{@render picture()}</span>
		<span class="t"><i class="ci"><Glyph name={page.glyph} size={21} /></i><span><b>{page.title}</b>{#if line}<small>{line}</small>{/if}</span></span>
	</button>
{/if}

<style>
	.c {
		display: flex;
		flex-direction: column;
		border-radius: 18px;
		text-align: left;
	}
	.sp {
		position: relative;
		display: flex;
		gap: 13px;
		width: 100%;
		aspect-ratio: 1.6;
		padding: 12px 14px;
		box-sizing: border-box;
		border-radius: 18px;
		background: var(--sp, var(--card));
		overflow: hidden;
		box-shadow: inset 0 0 0 1px rgb(20 25 50 / 0.07);
	}
	.c[aria-current] .sp {
		outline: 3px solid #4867cd;
		outline-offset: 3px;
	}
	.t {
		display: flex;
		align-self: stretch;
		align-items: flex-start;
		gap: 9px;
		margin-top: 9px;
	}
	.t b {
		display: block;
		font-size: 16px;
		font-weight: 600;
	}
	.t small {
		color: var(--mut);
		font-size: 14px;
	}
</style>
