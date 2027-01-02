<!--
  SheetGrid: the cells of a table as in a spreadsheet (drawing l66), with letters and numbers that
  stay in view. The cells an answer refers to are blue. Empty rows fill the rest of the screen.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { colIndexToLetter } from '@openmates/ui/src/components/embeds/sheets/sheetEmbedContent';
	import { hydrateEmbedLinks, hydrateWikiLinks, replaceInlineLinksInText } from '@openmates/ui/src/utils/embedLinkUtils';
	import type { Content } from '../pictures/results/fields';
	import { cellRange, type Sheet } from './sheetFile';

	let { content, used }: { content: Content; used: string } = $props();

	/** So many rows fill a tall screen. */
	const SCREEN = 22;
	const sheet = $derived(content.sheet as Sheet);
	const range = $derived(cellRange(used));
	const isUsed = (row: number, column: number): boolean =>
		!!range && row >= range.top && row <= range.bottom && column >= range.left && column <= range.right;
	let table = $state<HTMLTableElement>();

	// A page is drawn anew for every table, so its cells never change under these.
	onMount(() => {
		if (!table) return;
		table.querySelector('.used')?.scrollIntoView({ block: 'center', inline: 'center' });
		const links = [hydrateEmbedLinks(table), hydrateWikiLinks(table)];
		return () => links.forEach((end) => end?.());
	});
</script>

{#snippet words(cell: string)}
	{@const linked = replaceInlineLinksInText(cell)}
	<!-- eslint-disable-next-line svelte/no-at-html-tags -- replaceInlineLinksInText escapes the words around its own links -->
	{#if linked}{@html linked}{:else}{cell}{/if}
{/snippet}

<table bind:this={table} data-testid="tl-sheet">
	<thead>
		<tr><th class="n"></th>{#each sheet.titles as _, c (c)}<th aria-hidden="true">{colIndexToLetter(c)}</th>{/each}</tr>
	</thead>
	<tbody>
		<tr class="h"><th class="n"></th>{#each sheet.titles as title, c (c)}<th scope="col" style:text-align={sheet.sides[c]}>{@render words(title)}</th>{/each}</tr>
		{#each sheet.rows as row, r (r)}
			<tr class:s={sheet.sum && r === sheet.rows.length - 1}>
				<th class="n" scope="row">{r + 1}</th>
				{#each row as cell, c (c)}<td class:used={isUsed(r, c)} style:text-align={sheet.sides[c]} data-testid="tl-sheet-cell" data-cell="{colIndexToLetter(c)}{r + 1}">{@render words(cell)}</td>{/each}
			</tr>
		{/each}
		{#each { length: Math.max(0, SCREEN - sheet.rows.length) } as _, r (r)}
			<tr aria-hidden="true"><th class="n">{sheet.rows.length + r + 1}</th>{#each sheet.titles as _, c (c)}<td></td>{/each}</tr>
		{/each}
	</tbody>
</table>

<style>
	/* Lines are drawn by the cells themselves: joined borders would stay behind when the letters stand still. */
	table {
		width: 100%;
		border-collapse: separate;
		border-spacing: 0;
		font-size: 16.5px;
		background: var(--card);
	}
	td,
	th {
		box-sizing: border-box;
		max-width: 280px;
		height: 46px;
		padding: 6px 13px;
		border: 0 solid var(--line);
		border-width: 0 1px 1px 0;
		font-weight: 400;
		overflow-wrap: break-word;
		color: var(--ink);
	}
	thead th {
		position: sticky;
		top: 0;
		z-index: 2;
		height: 32px;
		padding: 0;
		border-top-width: 1px;
		background: var(--btn);
		color: var(--mut);
		font-size: 13.5px;
		text-align: center;
	}
	.n {
		position: sticky;
		left: 0;
		z-index: 1;
		width: 40px;
		min-width: 40px;
		padding: 0;
		background: var(--btn);
		color: var(--mut);
		font-size: 13.5px;
		text-align: center;
	}
	thead .n {
		z-index: 3;
	}
	.h th:not(.n) {
		font-weight: 600;
	}
	.s td {
		font-weight: 700;
		background: #e2f3ea;
		color: #123c27;
	}
	td.used {
		background: var(--used);
		color: var(--on-used);
	}
</style>
