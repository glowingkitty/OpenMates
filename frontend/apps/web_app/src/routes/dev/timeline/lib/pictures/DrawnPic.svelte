<!--
  DrawnPic: draws every DrawnPicture (contract "Third round"): the real words of a chat set
  large on a white page that is cropped like a document, on a calm tint. It fills the box it is
  placed in; all sizes follow that box, so the phone card, the large card and the narrow list
  use the same component. As in the design, pictures stay light in dark mode.
  Colours are computed from the tint seed (--h, --s); there are no fixed colours per chat.
-->
<script lang="ts">
	import type { DrawnPicture } from '../core/types';
	import { breakable, fitted, lines } from './fit';
	import { lookOf } from './tint';

	/** `chat`: id of the chat, so that all its pictures keep one colour. */
	let { picture, chat }: { picture: DrawnPicture; chat?: string } = $props();

	const look = $derived(lookOf(picture, chat));
	const table = $derived(picture.layout === 'table');
	/** A single command stands alone and large; longer code is a page of it. */
	const command = $derived(picture.code && !picture.code.includes('\n') ? picture.code : '');
	/** Longest entry of every column (the column names are set smaller); decides how large a table is set. */
	const widths = $derived(
		(picture.rows?.[0]?.cells ?? []).map((_, c) => Math.max(...(picture.rows ?? []).map((r, i) => (r.cells[c]?.length ?? 0) * (i ? 1 : 0.86))))
	);
	const setAt = (cols: number[]) => Math.min(7.2, (82 - 5 * (cols.length - 1)) / (0.58 * cols.reduce((a, b) => a + b, 0)));
	/** Columns are left out before letters get tiny. */
	const columns = $derived(widths.length > 2 && setAt(widths) < 5 ? 2 : widths.length);
	const rows = $derived(
		(picture.rows ?? []).slice(0, 6).map((row) => (table ? { ...row, cells: row.cells.slice(0, columns) } : row))
	);
	/** Words that stand alone on the tint; everything else is written on a page. */
	const open = $derived(
		Boolean(command) ||
			['number', 'quote', 'question'].includes(picture.layout) ||
			(picture.layout === 'text' && rows.length < 2 && (picture.heading?.length ?? 0) <= 95)
	);
	const heading = $derived(picture.heading ?? '');
	/** A figure stays on one line. */
	const figureSize = $derived(Math.min(20, 132 / Math.max(1, picture.figure?.length ?? 1)));
	/** Height for words that stand alone, without the padding, the quote mark and the figure. */
	const room = $derived(49 - (picture.layout === 'quote' ? 9 : 0) - (picture.figure ? figureSize * 1.05 + 2.6 : 0));
	const second = $derived(open && !command ? (rows[0]?.cells.join(' ') ?? '') : '');
	/** Words that share the card with a sentence below them step back a little for it. */
	const headingSize = $derived.by(() => {
		if (!open) return heading.length > 44 ? 7.3 : 8;
		if (command) return fitted(command, 78, 46, [12, 10.5, 9, 8]);
		if (picture.figure) return fitted(heading, 80, room, [7.8, 7, 6.4]);
		return fitted(heading, 81, room - (second ? 12 : 0), [15, 12.5, 11, 9.6, 8.4, 7.4]);
	});
	/** Whole lines that are left for the sentence below; it stands there in full or not at all. */
	const underLines = $derived(
		Math.max(0, Math.floor((room - 2.6 - lines(heading, headingSize, 81) * headingSize * 1.17) / 8.75))
	);
	const under = $derived(second && lines(second, 7, 81) <= underLines ? second : '');
	/** The narrow list has room for one thing only. */
	const one = $derived(
		picture.figure ?? picture.heading ?? (command || (picture.code?.split('\n')[0] ?? rows[0]?.cells.filter(Boolean).join(' ') ?? ''))
	);
	const oneSize = $derived(
		picture.figure ? Math.min(18, 82 / (0.68 * one.length)) : fitted(one, 82, 46, [17.5, 15.5, 13.5, 12.5])
	);
	/** "Day 1", "12 Mar": stands before its text instead of a number. */
	const isLabel = (cells: string[]) => cells.length === 2 && cells[0].length <= 8;
	/** A last cell this short is a value (price, amount, time) and stands on the right. */
	const isValue = (cells: string[]) => cells.length > 1 && cells[cells.length - 1].length <= 12;
</script>

<span
	class="dp {picture.layout} {look.place}"
	class:open
	style:--h={look.hue}
	style:--s={look.shade}
	style:--hd={headingSize}
	style:--fig={figureSize}
	style:--one={oneSize}
	style:--cell={table ? setAt(widths.slice(0, columns)) : undefined}
	class:command
	data-testid="tl-drawn"
	data-layout={picture.layout}
	aria-hidden="true"
>
	<span class="one">{picture.figure ? one.replaceAll(' ', '\u00a0') : breakable(one, 14)}</span>
	{#if command}
		<span class="say"><span class="cmd">{command.replaceAll('-', '-\u2060')}</span></span>
	{:else if open}
		<span class="say">
			{#if picture.figure}<span class="fig">{picture.figure}</span>{/if}
			{#if picture.heading}<span class="hd">{breakable(heading)}</span>{/if}
			{#if under}<span class="sub">{breakable(under)}</span>{/if}
		</span>
	{:else}
		<span class="page" style:--cols={Math.max(0, columns - 1)}>
			{#if picture.heading}<span class="hd">{breakable(heading, 16)}</span>{/if}
			{#if picture.code}<span class="code">{picture.code}</span>{/if}
			{#each rows as row, i (i)}
				<span
					class="row"
					class:strong={row.strong}
					class:top={table && i === 0}
					class:todo={row.done === false}
					class:value={table || (picture.layout !== 'events' && isValue(row.cells))}
					class:detail={!table && picture.layout !== 'events' && row.cells.length === 2 && !isValue(row.cells) && !isLabel(row.cells)}
				>
					{#if picture.layout === 'steps' && !isLabel(row.cells)}
						<i class="no">{i + 1}</i>
					{:else if row.done === true}
						<i class="ok"></i>
					{:else if row.done === false}
						<i class="box"></i>
					{:else if picture.layout === 'route'}
						<i class="stop"></i>
					{:else if picture.layout === 'list' || picture.layout === 'recipe'}
						<i class="dot"></i>
					{/if}
					<span class="cells">
						{#each row.cells as cell, c (c)}<span class="cell">{breakable(cell)}</span>{' '}{/each}
					</span>
				</span>
			{/each}
		</span>
	{/if}
</span>

<style>
	.dp {
		--tint: oklch(calc(0.945 - var(--s) * 0.022) calc(0.02 + var(--s) * 0.011) var(--h));
		--deep: oklch(0.47 0.11 var(--h));
		--paper: oklch(1 0 0);
		--pen: oklch(0.21 0.012 270);
		--soft: oklch(0.47 0.015 270);
		--rule: oklch(0.91 0.008 var(--h));
		--good: oklch(0.49 0.11 160);
		--due: oklch(0.5 0.13 45);
		position: absolute;
		inset: 0;
		overflow: hidden;
		border-radius: inherit;
		container-type: size;
		background: var(--tint);
		color: var(--pen);
		text-align: left;
		font-weight: 400;
		letter-spacing: -0.01em;
	}
	span {
		display: block;
	}
	i {
		font-style: normal;
		flex: none;
	}

	/* the page, cropped at the bottom and, by its place, at one side */
	.page {
		position: absolute;
		top: 8cqi;
		bottom: -4cqi;
		left: 9cqi;
		right: 9cqi;
		padding: 5.4cqi 6cqi 5cqi;
		/* a line that does not fit in full moves to a second column, out of sight */
		display: flex;
		flex-flow: column wrap;
		align-content: flex-start;
		column-gap: 12cqi;
		background: var(--paper);
		border-radius: 1.6cqi 1.6cqi 0 0;
		box-shadow: 0 1cqi 5cqi oklch(0.4 0.05 var(--h) / 0.16);
		overflow: hidden;
	}
	.left .page {
		left: 5cqi;
		right: 14cqi;
	}
	.right .page {
		left: 14cqi;
		right: 5cqi;
	}
	.page > * {
		flex: none;
		width: 100%;
		box-sizing: border-box;
	}
	/* a table and code are one block: they fade out where the card ends */
	.table .page::after,
	.code .page::after {
		content: '';
		position: absolute;
		inset: auto 0 0;
		height: 12cqi;
		background: linear-gradient(transparent, var(--paper) 85%);
	}
	/* the whole card is the page (design: `tax`, `trains`) */
	.wide .page,
	.table .page {
		inset: 0;
		padding: 7.5cqi 8cqi 3cqi;
		border-radius: 0;
		box-shadow: none;
	}
	.wide:not(.table, .code) .page {
		background: linear-gradient(var(--tint) 0 3.4cqi, var(--paper) 3.4cqi);
		padding-top: 9.5cqi;
	}

	.dp::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: inherit;
		box-shadow: inset 0 0 0 1px oklch(0.2 0.04 270 / 0.08);
	}

	.hd {
		font-weight: 700;
		font-size: calc(var(--hd) * 1cqi);
		line-height: 1.17;
		letter-spacing: -0.02em;
		overflow-wrap: break-word;
		text-wrap: pretty;
	}
	.page .hd {
		margin-bottom: 2.6cqi;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		overflow: hidden;
	}
	/* points say more than a long opening */
	.page:has(.no, .dot, .ok, .box, .stop) .hd {
		-webkit-line-clamp: 2;
		line-clamp: 2;
	}
	.row {
		display: flex;
		align-items: flex-start;
		gap: 2.6cqi;
		font-size: 7.2cqi;
		line-height: 1.24;
		margin-bottom: 2cqi;
	}
	.cells {
		flex: 1;
		min-width: 0;
	}
	.cell {
		display: inline;
		overflow-wrap: anywhere;
	}
	.cell:first-child:not(:last-child) {
		font-weight: 600;
	}
	.cell:not(:first-child) {
		color: var(--soft);
	}
	.value .cells {
		display: flex;
		gap: 3cqi;
		justify-content: space-between;
	}
	.value .cell:not(:first-child) {
		color: var(--pen);
		font-weight: 600;
		white-space: nowrap;
		text-align: right;
	}
	.strong .cell {
		font-weight: 700;
	}

	.dot {
		width: 2.2cqi;
		height: 2.2cqi;
		margin-top: 3.3cqi;
		border-radius: 50%;
		background: var(--deep);
	}
	.no {
		width: 9cqi;
		height: 9cqi;
		border-radius: 50%;
		background: var(--tint);
		color: var(--deep);
		font-size: 6.2cqi;
		font-weight: 700;
		line-height: 9cqi;
		text-align: center;
	}
	.steps .row .no + .cells {
		padding-top: 0.2cqi;
	}
	.ok {
		width: 5cqi;
		height: 2.8cqi;
		margin: 2cqi 0.6cqi 0 0.4cqi;
		border: solid var(--good);
		border-width: 0 0 1.1cqi 1.1cqi;
		transform: rotate(-45deg);
	}
	.box {
		width: 5.6cqi;
		height: 5.6cqi;
		margin-top: 1.7cqi;
		border: 1.1cqi solid var(--due);
		border-radius: 1.4cqi;
	}
	.todo .cell:first-child {
		color: var(--due);
	}

	/* table: the row of column names, then lines; a column is as wide as its longest entry */
	.table .hd {
		display: none;
	}
	.table .page {
		display: grid;
		grid-template-columns: minmax(0, 1fr) repeat(var(--cols), auto);
		column-gap: 5cqi;
		align-content: start;
	}
	.table .row,
	.table .cells {
		display: grid;
		grid-column: 1 / -1;
		grid-template-columns: subgrid;
		align-items: baseline;
	}
	.table .row {
		margin: 0;
		padding: 2.5cqi 0;
		border-bottom: 1px solid var(--rule);
		font-size: calc(var(--cell) * 1cqi);
	}
	.table .row .cell {
		white-space: nowrap;
	}
	.table .row .cell:not(:first-child) {
		font-weight: 500;
	}
	.table .row.strong .cell {
		font-weight: 700;
	}
	.table .row.top {
		padding-top: 0;
		font-size: calc(var(--cell) * 0.86cqi);
	}
	.table .row.top .cell {
		color: var(--soft);
		font-weight: 500;
	}

	/* results: what was looked for stands small above them; the best one's price is marked */
	.results .hd {
		font-size: 6cqi;
		font-weight: 600;
		letter-spacing: -0.01em;
		color: var(--soft);
	}
	.results .strong.value .cell:last-child {
		color: var(--good);
	}

	/* stops joined by a line */
	.route .row {
		position: relative;
	}
	.stop {
		width: 4.4cqi;
		height: 4.4cqi;
		margin-top: 2.2cqi;
		border: 1.2cqi solid var(--deep);
		border-radius: 50%;
	}
	.route .row:not(:last-child)::after {
		content: '';
		position: absolute;
		left: 1.8cqi;
		top: 7.6cqi;
		bottom: -3.4cqi;
		width: 0.8cqi;
		background: var(--deep);
		opacity: 0.35;
	}
	/* a label (day, date) before the title */
	.events .cell:first-child:not(:last-child),
	.steps .row:not(.detail) .cell:first-child:not(:last-child) {
		color: var(--deep);
	}
	.events .cell:not(:first-child),
	.steps .row:not(.detail) .cell:not(:first-child) {
		color: var(--pen);
	}
	.events .row + .row {
		padding-top: 2cqi;
		border-top: 1px solid var(--rule);
	}
	.mail .row:first-of-type,
	.text .row .cell {
		color: var(--soft);
	}

	.dp.code {
		--paper: oklch(0.27 0.03 var(--h));
	}
	.dp.code .hd {
		display: none;
	}
	.page .code {
		color: oklch(0.93 0.03 var(--h));
		font: 500 6.3cqi/1.5 ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
		letter-spacing: 0;
		white-space: pre;
	}
	.dp.command {
		background: oklch(0.27 0.03 var(--h));
	}
	.cmd {
		color: oklch(0.93 0.03 var(--h));
		font: 500 calc(var(--hd) * 1cqi) / 1.35 ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
		letter-spacing: 0;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}

	/* words that stand alone */
	.say {
		position: absolute;
		inset: 0;
		padding: 7cqi 9cqi;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 2.6cqi;
	}
	.open.wide .say {
		justify-content: flex-start;
		padding-top: 10cqi;
	}
	.open.right .say {
		justify-content: flex-end;
		padding-bottom: 9cqi;
	}
	.fig {
		color: var(--deep);
		font-weight: 700;
		font-size: calc(var(--fig) * 1cqi);
		line-height: 1.05;
		letter-spacing: -0.03em;
		white-space: nowrap;
	}
	.number .say .hd {
		font-weight: 500;
		letter-spacing: -0.01em;
	}
	.sub {
		font-size: 7cqi;
		line-height: 1.25;
		color: var(--soft);
	}
	.quote .say::before {
		content: '“';
		height: 6.4cqi;
		color: var(--deep);
		font-weight: 700;
		font-size: 18cqi;
		line-height: 0.95;
	}
	.one {
		display: none;
	}

	/* the large card and laptop cards: more of the document, still large letters */
	@container (min-width: 260px) {
		.page {
			top: 7cqi;
			padding: 5cqi 5.4cqi 5.4cqi;
		}
		.page .hd {
			font-size: calc(var(--hd) * 0.8cqi);
		}
		.row {
			font-size: 5.2cqi;
			gap: 2.2cqi;
			margin-bottom: 1.8cqi;
		}
		.dot {
			width: 1.6cqi;
			height: 1.6cqi;
			margin-top: 2.4cqi;
		}
		.no {
			width: 6.8cqi;
			height: 6.8cqi;
			font-size: 4.4cqi;
			line-height: 6.8cqi;
		}
		.ok {
			width: 3.8cqi;
			height: 2.1cqi;
			margin-top: 1.5cqi;
			border-width: 0 0 0.8cqi 0.8cqi;
		}
		.box {
			width: 4.4cqi;
			height: 4.4cqi;
			margin-top: 1cqi;
			border-width: 0.8cqi;
		}
		.stop {
			width: 3.4cqi;
			height: 3.4cqi;
			margin-top: 1.5cqi;
			border-width: 0.9cqi;
		}
		.route .row:not(:last-child)::after {
			left: 1.4cqi;
			top: 5.4cqi;
			bottom: -2.8cqi;
			width: 0.6cqi;
		}
		.table .row {
			font-size: calc(var(--cell) * 0.78cqi);
		}
		.table .row.top {
			font-size: calc(var(--cell) * 0.68cqi);
		}
		.page .code {
			font-size: 4.6cqi;
		}
		.say .hd {
			font-size: calc(var(--hd) * 0.88cqi);
		}
		.sub {
			font-size: 5.2cqi;
		}
		.cmd {
			font-size: calc(var(--hd) * 0.8cqi);
		}
		.results .page .hd {
			font-size: 4.4cqi;
		}
	}
	/* small cards: the term says enough, what follows it would only be cut */
	@container (max-width: 259px) {
		.detail .cell:not(:first-child) {
			display: none;
		}
	}
	/* the narrow list: one thing, the figure or the heading, nothing else */
	@container (max-width: 120px) {
		.dp .page,
		.dp .say {
			display: none;
		}
		.one {
			position: absolute;
			inset: 0;
			margin: auto 9cqi;
			height: fit-content;
			display: -webkit-box;
			-webkit-box-orient: vertical;
			-webkit-line-clamp: 3;
			line-clamp: 3;
			overflow: hidden;
			font-weight: 700;
			font-size: calc(var(--one) * 1cqi);
			line-height: 1.17;
			letter-spacing: -0.02em;
			overflow-wrap: break-word;
		}
		.number .one {
			white-space: nowrap;
			color: var(--deep);
		}
		/* the box itself cannot follow its own width, so the words bring the dark field */
		.code .one {
			background: oklch(0.27 0.03 var(--h));
			box-shadow: 0 0 0 100cqi oklch(0.27 0.03 var(--h));
			color: oklch(0.93 0.03 var(--h));
		}
	}
</style>
