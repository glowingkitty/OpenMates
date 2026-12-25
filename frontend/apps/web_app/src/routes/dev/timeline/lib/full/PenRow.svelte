<!--
  PenRow: the pen of a result page (drawings f7 and fb, `.tlr`). Closed it is one round button; one
  tap opens the row from the left: the text marker where there are words, three colours, undo, and
  the X that folds it back.
-->
<script lang="ts">
	import Glyph from '../core/Glyph.svelte';
	import { PEN_COLOURS } from '../draw/ink.svelte';
	import type { PageMarks } from './marks.svelte';
	import { S } from './strings';

	let { marks, words }: { marks: PageMarks; words: boolean } = $props();

	const first = $derived(words ? 'words' : PEN_COLOURS[0].value);
</script>

{#if !marks.tool}
	<button class="pen" aria-label={S.pen} data-testid="tl-page-pen" onclick={() => marks.toggle(first)}><Glyph name="sk" size={23} /></button>
{:else}
	<div class="row" role="group" aria-label={S.pen} data-testid="tl-page-pens">
		{#if words}
			<button class="marker" aria-label={S.markWords} aria-pressed={marks.tool === 'words'} data-testid="tl-page-marker" onclick={() => (marks.tool = 'words')}>
				<!-- The drawn text cursor (`IBM`). -->
				<svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" aria-hidden="true"><path d="M8 4c2 0 4 .6 4 2.500 0-1.900 2-2.500 4-2.500M12 6.500v11M8 20c2 0 4-.6 4-2.500 0 1.900 2 2.500 4 2.500" /></svg>
			</button>
			<s></s>
		{/if}
		{#each PEN_COLOURS as c (c.id)}
			<button class="col" style:--c={c.value} aria-label={c.label} aria-pressed={marks.tool === c.value} data-testid="tl-page-pen-{c.id}" onclick={() => (marks.tool = c.value)}></button>
		{/each}
		<button class="tool" aria-label={S.undo} disabled={marks.list.length === 0} data-testid="tl-page-undo" onclick={() => marks.undo()}><Glyph name="un" size={21} width={2.2} /></button>
		<s></s>
		<button class="tool" aria-label={S.penDone} data-testid="tl-page-pen-done" onclick={() => (marks.tool = null)}><Glyph name="x" size={21} width={2.6} /></button>
	</div>
{/if}

<style>
	.pen {
		width: 52px;
		height: 52px;
		border-radius: 50%;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
		flex: none;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 7px;
		height: 58px;
		padding: 0 8px;
		border-radius: 29px;
		background: var(--btn);
		color: var(--bi);
		animation: unfold 0.3s cubic-bezier(0.2, 0.8, 0.25, 1);
	}
	@keyframes unfold {
		from {
			clip-path: inset(0 82% 0 0 round 29px);
			opacity: 0.6;
		}
		to {
			clip-path: inset(0 0 0 0 round 29px);
		}
	}
	s {
		width: 1.5px;
		height: 26px;
		background: var(--bi);
		opacity: 0.2;
		margin: 0 3px;
	}
	.marker {
		width: 46px;
		height: 46px;
		border-radius: 50%;
		display: grid;
		place-items: center;
		background: var(--marker);
		color: var(--on-marker);
		flex: none;
	}
	.marker[aria-pressed='true'] {
		box-shadow:
			0 0 0 3px var(--btn),
			0 0 0 5.5px var(--marker-edge);
	}
	.col,
	.tool {
		width: 42px;
		height: 44px;
		display: grid;
		place-items: center;
		color: var(--bi);
		flex: 0 1 auto;
	}
	.col::before {
		content: '';
		width: 22px;
		height: 22px;
		border-radius: 50%;
		background: var(--c);
	}
	.col[aria-pressed='true']::before {
		box-shadow:
			0 0 0 2.5px var(--btn),
			0 0 0 5px var(--c);
	}
	.tool:disabled {
		opacity: 0.3;
	}
	@media (prefers-reduced-motion: reduce) {
		.row {
			animation: none;
		}
	}
</style>
