<!--
  DrawnPic: draws every DrawnPicture (contract "Third round"): the real words of a chat set
  large on a white page that is cropped like a document, on a calm tint. It fills the box it is
  placed in; all sizes follow that box, so the phone card, the large card and the narrow list
  use the same component. As in the design, pictures stay light in dark mode.
  Every class starts with "dp": styles of the page around the picture (".names", ".top") cannot reach it.
  Colours are computed from the tint seed (--h, --s); there are no fixed colours per chat.
-->
<script lang="ts">
	import { text } from '@repo/ui';
	import type { DrawnPicture } from '../core/types';
	import InfoPicture from './info/InfoPicture.svelte';
	import { breakable, countSteps, cutText, fitted, isLabel, layPoints, layTable, lines, TABLE_BREAK, TABLE_GAP } from './fit';
	import { lookOf } from './tint';

	/** `chat`: id of the chat, so that all its pictures keep one colour. `late`: a title that waits for the picture; it has no colour yet and is seen only once `read` is set. `labelled`: a label lies over the lower left (the time of a card under Next), so words that stand alone end above it. */
	let { picture, chat, late = false, read = false, labelled = false }: { picture: DrawnPicture; chat?: string; late?: boolean; read?: boolean; labelled?: boolean } = $props();

	/** Below this width (px) the picture of a template has few and large words, as on the watch. */
	const SMALL = 260;
	let width = $state(0);
	const look = $derived(lookOf(picture, chat));
	const table = $derived(picture.layout === 'table');
	/** A single command stands alone and large; longer code is a page of it. */
	const command = $derived(picture.code && !picture.code.includes('\n') ? picture.code : '');
	/** A table shows what its rows are about and two or three things side by side. */
	const rows = $derived(
		(picture.rows ?? []).slice(0, 6).map((row) => (table ? { ...row, cells: row.cells.slice(0, 4) } : row))
	);
	const set = $derived(table && rows.length ? layTable(rows.map((row) => row.cells), picture.total) : undefined);
	/** A single point is no list: its words stand alone and large. */
	const lone = $derived(!table && !picture.code && !picture.total && rows.length === 1 && rows[0].cells[0].length <= 95);
	/** A document lies as a page on its ground; an email shows to whom, subject and beginning. Both are cropped at the bottom. */
	const paper = $derived(picture.layout === 'document' || picture.layout === 'mail' ? picture.layout : undefined);
	/** What was searched for says nothing the title below does not say; the results stand for themselves. Under a label there is room for the points alone. */
	const spoken = $derived((picture.layout === 'results' || (labelled && !table)) && rows.length > 1 ? undefined : picture.heading);
	/** Words that stand alone on the tint; everything else is written on a page. */
	const open = $derived(
		Boolean(command) ||
			lone ||
			['number', 'quote', 'question', 'app'].includes(picture.layout) ||
			(picture.layout === 'text' && rows.length < 2 && (picture.heading?.length ?? 0) <= 95)
	);
	const heading = $derived(spoken ?? (lone ? rows[0].cells[0] : ''));
	/** A figure stays on one line. */
	const figureSize = $derived(Math.min(20, 132 / Math.max(1, picture.figure?.length ?? 1)));
	/** Height for words that stand alone, without the padding, the quote mark and the figure. */
	const room = $derived((labelled ? 31 : 49) - (picture.layout === 'quote' ? 9 : 0) - (picture.figure ? figureSize * 1.05 + 2.6 : 0));
	const second = $derived(open && !command ? (rows[0]?.cells.slice(lone && !spoken ? 1 : 0).join(' ') ?? '') : '');
	/** Height kept free for the sentence below: all of it when it is short. */
	const secondRoom = $derived.by(() => {
		const count = second ? lines(second, 7, 81) : 0;
		return count > 3 ? 12 : count && count * 8.75 + 2.6;
	});
	/** Words that share the card with a sentence below them step back a little for it. */
	const headingSize = $derived.by(() => {
		if (!open && picture.titled) return [8, 7.3].find((size) => lines(heading, size, 78) === 1) ?? ([6.6, 6].find((size) => lines(heading, size, 78) <= 2) ?? 6);
		if (!open) return lines(heading, 8, 78) > 1 ? 7.3 : 8;
		if (command) return fitted(command, 78, 46, [12, 10.5, 9, 8]);
		if (picture.figure) return fitted(heading, 80, room, [7.8, 7, 6.4]);
		return fitted(heading, 81, room - secondRoom, labelled ? [12.5, 11, 9.6, 8.4, 7.4, 6.4] : [15, 12.5, 11, 9.6, 8.4, 7.4]);
	});
	/** Whole lines that are left for the sentence below; it stands there in full or not at all. */
	const underLines = $derived(
		Math.max(0, Math.floor((room - 2.6 - lines(heading, headingSize, 81) * headingSize * 1.17) / 8.75))
	);
	const under = $derived(second && lines(second, 7, 81) <= underLines ? second : '');
	/** Lines of the heading on a small page, at most two, and the height they take. */
	const headLines = $derived(spoken ? Math.min(2, lines(heading, headingSize, 78)) : 0);
	const headTop = (count: number) => (count ? count * headingSize * 1.17 + 1.8 : 0);
	/** The cell of a row that holds its words: after a label ("Day 1"), else the first. */
	const wordsAt = (cells: string[]) => (isLabel(picture.layout, cells) ? 1 : 0);
	/** Width that is left for the words beside the mark, the label or the value of a row (cqi). */
	const widthOf = (cells: string[]): number => {
		if (isLabel(picture.layout, cells)) return 80 - (cells[0].length + 1) * 3.9;
		const mark = { steps: 11.5, route: 7, list: 4.8, recipe: 4.8 }[picture.layout as string] ?? 0;
		return 80 - mark - (isValue(cells) ? 3 + cells[cells.length - 1].length * 4.2 : 0);
	};
	/** The points a small card shows, and how; rows of a table are counted by their height instead. */
	const wanted = $derived(
		rows.map(({ cells, done }, i) => ({
			text: cells[wordsAt(cells)],
			width: widthOf(cells) - (done === undefined ? 0 : 8.2),
			extra: picture.layout === 'events' && i ? 2 : 0
		}))
	);
	/** Steps of which not all fit: how many a small and a large card show above the last line. */
	const counted = $derived(
		picture.layout === 'steps' && picture.titled
			? countSteps(wanted, picture.total ?? rows.length, {
					small: headTop(headLines),
					large: headLines && lines(heading, headingSize * 0.8, 70) * headingSize * 0.94 + 2.6
				})
			: undefined
	);
	const atFull = $derived(
		table || picture.code ? undefined : layPoints(counted ? wanted.slice(0, counted.small) : wanted, headTop(headLines), picture.titled)
	);
	/** How many rows or steps are not on a small and on a large card. */
	const missing = $derived.by(() => {
		const shown = set ? { small: set.small - 1, large: set.large - 1 } : counted;
		const total = picture.total ?? rows.length - (table ? 1 : 0);
		return { small: shown ? total - shown.small : 0, large: shown ? total - shown.large : 0 };
	});
	const more = (count: number) => $text(table ? 'timeline_cards.more_rows' : 'timeline_cards.more_steps', { values: { count } });
	/** A heading of two lines ends after one when the points below it need the room to be read. */
	const briefHead = $derived.by(() => {
		if (picture.titled || headLines < 2 || !atFull || !rows.length) return undefined;
		if (atFull.filter(({ text }, i) => text === wanted[i].text).length >= Math.min(2, rows.length)) return undefined;
		const text = cutText(heading, 78, 1, headingSize * 0.57);
		const laid = layPoints(wanted, headTop(1));
		const height = (shown: typeof laid) => shown.reduce((sum, { count }) => sum + count, 0);
		return text !== heading && text.includes(' ') && height(laid) > height(atFull) ? { text, points: laid } : undefined;
	});
	const points = $derived(briefHead?.points ?? atFull);
	const brief = (cells: string[], i: number, c: number): string =>
		points?.[i] && c === wordsAt(cells) ? points[i].text : cells[c];
	/** The narrow list has room for one thing only. */
	const one = $derived(
		picture.figure ?? spoken ?? (command || (picture.code?.split('\n')[0] ?? rows[0]?.cells.filter(Boolean).join(' ') ?? ''))
	);
	const oneSize = $derived(
		picture.figure ? Math.min(18, 82 / (0.68 * one.length)) : fitted(one, 82, 46, [17.5, 15.5, 13.5, 12.5])
	);
	/** Its three lines end after a whole word, unless hardly anything would be left. */
	const oneText = $derived.by(() => {
		if (lines(one, (oneSize * 0.5) / 0.57, 82) <= 3) return one;
		const cut = cutText(one, 82, 3, oneSize * 0.54);
		return cut.length >= 16 ? cut : one;
	});
	/** A last cell this short is a value (price, amount, time) and stands on the right. */
	const isValue = (cells: string[]) => cells.length > 1 && cells[cells.length - 1].length <= 12;
</script>

{#if picture.info}
<span class="dp-info" bind:clientWidth={width} data-testid="tl-drawn" data-layout={picture.info.template} aria-hidden="true">
	<InfoPicture picture={picture.info} size={width && width < SMALL ? 'watch' : 'card'} />
</span>
{:else}
<span
	class="dp dp-{picture.layout} dp-{look.place}"
	class:dp-open={open}
	style:--h={look.hue}
	style:--s={look.shade}
	style:--hd={headingSize}
	style:--fig={figureSize}
	style:--one={oneSize}
	style:--cell={set?.size}
	style:--cols={set?.widths.map((width) => `minmax(0, ${width.toFixed(2)}fr)`).join(' ')}
	style:--gap={set && `${TABLE_GAP}cqi`}
	style:--pad={set && `${set.pad.toFixed(2)}cqi`}
	style:--pad-large={set && `${set.padLarge.toFixed(2)}cqi`}
	class:dp-command={command}
	class:dp-late={late}
	class:dp-brief={counted?.short}
	class:dp-labelled={labelled}
	class:dp-read={late && read}
	data-testid="tl-drawn"
	data-layout={picture.layout}
	aria-hidden="true"
>
	<span class="dp-one">{picture.figure ? one.replaceAll(' ', '\u00a0') : breakable(oneText, 12)}</span>
	{#if command}
		<span class="dp-say"><span class="dp-cmd">{command.replaceAll('-', '-\u2060')}</span></span>
	{:else if paper}
		<span class="dp-paper">
			{#if paper === 'mail' && rows[0]?.strong}<span class="dp-to">{$text('embeds.mail.to')} <b>{rows[0].cells[0]}</b></span>{/if}
			{#if picture.heading}<span class="dp-title">{breakable(picture.heading, 16)}</span>{/if}
			{#each paper === 'mail' && rows[0]?.strong ? rows.slice(1) : rows as row, i (i)}
				<span class="dp-text" class:dp-sub-title={row.strong}>{breakable(row.cells[0], 16)}</span>
			{/each}
		</span>
	{:else if open}
		<span class="dp-say">
			{#if picture.figure}<span class="dp-fig">{picture.figure}</span>{/if}
			{#if heading}<span class="dp-hd">{breakable(heading)}</span>{/if}
			{#if under}<span class="dp-sub">{breakable(under)}</span>{/if}
		</span>
	{:else}
		<span class="dp-page">
			{#if spoken}<span class="dp-hd">{#if briefHead}<span class="dp-full">{breakable(spoken, 16)}</span><span class="dp-short">{briefHead.text}</span>{:else}{breakable(spoken, 16)}{/if}</span>{/if}
			{#if picture.code}<span class="dp-code">{picture.code}</span>{/if}
			{#each rows as row, i (i)}
				<span
					class="dp-row"
					class:dp-strong={row.strong}
					class:dp-names={table && i === 0}
					class:dp-over={i >= (points?.length ?? set?.small ?? 6)}
					class:dp-overlarge={i >= (set?.large ?? counted?.large ?? 6)}
					class:dp-todo={row.done === false}
					style:--clamp={points?.[i]?.count}
					class:dp-value={table || (picture.layout !== 'events' && isValue(row.cells))}
					class:dp-detail={!table && picture.layout !== 'events' && row.cells.length === 2 && !isValue(row.cells) && !isLabel(picture.layout, row.cells)}
				>
					{#if picture.layout === 'steps' && !isLabel(picture.layout, row.cells)}
						<i class="dp-no">{i + 1}</i>
					{:else if row.done === true}
						<i class="dp-ok"></i>
					{:else if row.done === false}
						<i class="dp-box"></i>
					{:else if picture.layout === 'route'}
						<i class="dp-stop"></i>
					{:else if picture.layout === 'list' || picture.layout === 'recipe'}
						<i class="dp-dot"></i>
					{/if}
					<span class="dp-cells">
						{#each row.cells as cell, c (c)}
							{@const short = set?.cells.small[i][c] ?? brief(row.cells, i, c)}
							{@const long = set?.cells.large[i][c] ?? cell}
							<span class="dp-cell">{#if short === long}{breakable(long, table ? TABLE_BREAK : undefined)}{:else}<span class="dp-full">{breakable(long, table ? TABLE_BREAK : undefined)}</span><span class="dp-short">{breakable(short, table ? TABLE_BREAK : undefined)}</span>{/if}</span>{' '}
						{/each}
					</span>
				</span>
			{/each}
			{#if missing.large > 0}<span class="dp-more dp-full" data-testid="tl-card-more">{more(missing.large)}</span>{/if}
			{#if missing.small > 0}<span class="dp-more dp-short" data-testid="tl-card-more">{more(missing.small)}</span>{/if}
		</span>
	{/if}
</span>
{/if}

<style>
	.dp-info {
		position: absolute;
		inset: 0;
		overflow: hidden;
		border-radius: inherit;
	}
	.dp {
		--tint: oklch(calc(0.955 - var(--s) * 0.017) calc(0.016 + var(--s) * 0.01) var(--h));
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
	.dp-page {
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
	.dp-left .dp-page {
		left: 5cqi;
		right: 14cqi;
	}
	.dp-right .dp-page {
		left: 14cqi;
		right: 5cqi;
	}
	.dp-page > * {
		flex: none;
		width: 100%;
		box-sizing: border-box;
	}
	/* code is one block: it fades out where the card ends */
	.dp-code .dp-page::after {
		content: '';
		position: absolute;
		inset: auto 0 0;
		height: 12cqi;
		background: linear-gradient(transparent, var(--paper) 85%);
	}
	/* the whole card is the page (design: `tax`, `trains`) */
	.dp-wide .dp-page,
	.dp-table .dp-page {
		inset: 0;
		padding: 7.5cqi 8cqi 3cqi;
		border-radius: 0;
		box-shadow: none;
	}
	.dp-wide:not(.dp-table, .dp-code) .dp-page {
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

	.dp-hd {
		font-weight: 700;
		font-size: calc(var(--hd) * 1cqi);
		line-height: 1.17;
		letter-spacing: -0.02em;
		overflow-wrap: break-word;
		text-wrap: pretty;
	}
	.dp-page .dp-hd {
		margin-bottom: 2.6cqi;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		overflow: hidden;
	}
	/* points say more than a long opening */
	.dp-page:has(.dp-no, .dp-dot, .dp-ok, .dp-box, .dp-stop) .dp-hd {
		-webkit-line-clamp: 2;
		line-clamp: 2;
	}
	.dp-row {
		display: flex;
		align-items: flex-start;
		gap: 2.6cqi;
		font-size: 7.2cqi;
		line-height: 1.24;
		margin-bottom: 2cqi;
	}
	.dp-cells {
		flex: 1;
		min-width: 0;
	}
	.dp-cell {
		display: inline;
		overflow-wrap: anywhere;
	}
	.dp-full {
		display: inline;
	}
	.dp-short {
		display: none;
	}
	.dp-cell:first-child:not(:last-child) {
		font-weight: 600;
	}
	.dp-cell:not(:first-child) {
		color: var(--soft);
	}
	.dp-value .dp-cells {
		display: flex;
		gap: 3cqi;
		justify-content: space-between;
	}
	.dp-value .dp-cell:not(:first-child) {
		color: var(--pen);
		font-weight: 600;
		white-space: nowrap;
		text-align: right;
	}
	.dp-strong .dp-cell {
		font-weight: 700;
	}

	.dp-dot {
		width: 2.2cqi;
		height: 2.2cqi;
		margin-top: 3.3cqi;
		border-radius: 50%;
		background: var(--deep);
	}
	.dp-no {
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
	.dp-steps .dp-row .dp-no + .dp-cells {
		padding-top: 0.2cqi;
	}
	.dp-ok {
		width: 5cqi;
		height: 2.8cqi;
		margin: 2cqi 0.6cqi 0 0.4cqi;
		border: solid var(--good);
		border-width: 0 0 1.1cqi 1.1cqi;
		transform: rotate(-45deg);
	}
	.dp-box {
		width: 5.6cqi;
		height: 5.6cqi;
		margin-top: 1.7cqi;
		border: 1.1cqi solid var(--due);
		border-radius: 1.4cqi;
	}
	.dp-todo .dp-cell:first-child {
		color: var(--due);
	}

	/* table: the row of column names, then lines; every row has the same columns */
	.dp-table .dp-hd {
		display: none;
	}
	/* a short table stands in the middle; one that fills the card starts at the top and is cropped below */
	.dp-table .dp-page {
		padding-inline: 6cqi;
		flex-wrap: nowrap;
		justify-content: safe center;
	}
	/* as much room below as above, given up as soon as the rows need it */
	.dp-table .dp-page::after {
		content: '';
		flex: 0 1 4.5cqi;
	}
	.dp-table .dp-cells {
		display: grid;
		grid-template-columns: var(--cols);
		column-gap: var(--gap);
		align-items: baseline;
	}
	.dp-table .dp-row {
		margin: 0;
		padding: var(--pad) 0;
		border-bottom: 1px solid var(--rule);
		font-size: calc(var(--cell) * 1cqi);
	}
	.dp-table .dp-row .dp-cell {
		white-space: normal;
		overflow-wrap: normal;
	}
	.dp-table .dp-row .dp-cell:not(:first-child) {
		font-weight: 500;
	}
	.dp-table .dp-row.dp-strong .dp-cell {
		font-weight: 700;
	}
	.dp-table .dp-row.dp-names {
		padding-top: 0;
		font-size: calc(var(--cell) * 0.86cqi);
	}
	.dp-table .dp-row.dp-names .dp-cell {
		color: var(--soft);
		font-weight: 500;
	}

	/* a document and an email as drawn by the owner at 330 px: 1 px there is 0.303cqi */
	.dp.dp-document {
		background: #cfdcfb;
	}
	.dp.dp-mail {
		background: #fff;
	}
	.dp-paper {
		position: absolute;
		inset: 0;
		padding: 4.55cqi 5.76cqi;
		overflow: hidden;
		background: #fff;
		color: #17191e;
		overflow-wrap: break-word;
	}
	.dp-document .dp-paper {
		inset: 6.06cqi 10.3cqi 0;
		padding: 5.15cqi 5.76cqi;
		border-radius: 2.12cqi 2.12cqi 0 0;
		box-shadow: 0 1.52cqi 4.85cqi #0003;
	}
	.dp-title {
		font-size: 6.36cqi;
		font-weight: 700;
		line-height: 1.2;
	}
	.dp-text {
		font-size: 4.24cqi;
		line-height: 1.45;
	}
	.dp-text + .dp-text {
		margin-top: 1.2cqi;
	}
	.dp-paper .dp-sub-title {
		margin: 2.73cqi 0 0.9cqi;
		color: #3553c4;
		font-weight: 700;
	}
	.dp-document .dp-title + .dp-text:not(.dp-sub-title) {
		margin-top: 2.4cqi;
	}
	.dp-mail .dp-title {
		margin: 3.03cqi 0 1.82cqi;
		font-size: 5.76cqi;
	}
	.dp-mail .dp-text {
		font-size: 4.39cqi;
	}
	.dp-to {
		padding-bottom: 2.42cqi;
		border-bottom: 1px solid #e3e5ea;
		color: #5a6480;
		font-size: 4.24cqi;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.dp-to b {
		color: #17191e;
	}

	/* the quiet last line: how many rows or steps the card has no room for */
	.dp-page > .dp-more {
		color: var(--soft);
		font-size: 6.2cqi;
		line-height: 1.24;
	}
	.dp-steps .dp-more {
		padding-left: 11.6cqi;
	}
	.dp-table .dp-page > .dp-more {
		padding-top: 1.4cqi;
		font-size: calc(var(--cell) * 0.86cqi);
	}

	/* results: the best one's price is marked */
	.dp-results .dp-strong.dp-value .dp-cell:last-child {
		color: var(--good);
	}

	/* stops joined by a line */
	.dp-route .dp-row {
		position: relative;
	}
	.dp-stop {
		width: 4.4cqi;
		height: 4.4cqi;
		margin-top: 2.2cqi;
		border: 1.2cqi solid var(--deep);
		border-radius: 50%;
	}
	.dp-route .dp-row:not(:last-child)::after {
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
	.dp-events .dp-cell:first-child:not(:last-child),
	.dp-steps .dp-row:not(.dp-detail) .dp-cell:first-child:not(:last-child) {
		color: var(--deep);
	}
	.dp-events .dp-cell:not(:first-child),
	.dp-steps .dp-row:not(.dp-detail) .dp-cell:not(:first-child) {
		color: var(--pen);
	}
	.dp-events .dp-row + .dp-row {
		padding-top: 2cqi;
		border-top: 1px solid var(--rule);
	}
	.dp-mail .dp-row:first-of-type,
	.dp-text .dp-row .dp-cell {
		color: var(--soft);
	}

	.dp.dp-code {
		--paper: oklch(0.27 0.03 var(--h));
	}
	.dp.dp-code .dp-hd {
		display: none;
	}
	.dp-page .dp-code {
		color: oklch(0.93 0.03 var(--h));
		font: 500 6.3cqi/1.5 ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
		letter-spacing: 0;
		white-space: pre;
		overflow: hidden;
		/* a long line of code fades out instead of being cut through a letter */
		mask-image: linear-gradient(90deg, black calc(100% - 14cqi), transparent);
	}
	.dp.dp-command {
		background: oklch(0.27 0.03 var(--h));
	}
	.dp-cmd {
		color: oklch(0.93 0.03 var(--h));
		font: 500 calc(var(--hd) * 1cqi) / 1.35 ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
		letter-spacing: 0;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}

	/* words that stand alone */
	.dp-say {
		position: absolute;
		inset: 0;
		padding: 7cqi 9cqi;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 2.6cqi;
	}
	/* 8 px below the label, its 28 px and a gap of 4 px */
	.dp-labelled .dp-say {
		bottom: 40px;
		padding-bottom: 0;
	}
	/* points that would lie under the label move to the second column, out of sight */
	.dp.dp-labelled:not(.dp-table, .dp-code) .dp-page {
		flex-wrap: wrap;
		padding-bottom: calc(40px + 4cqi);
	}
	.dp-fig {
		color: var(--deep);
		font-weight: 700;
		font-size: calc(var(--fig) * 1cqi);
		line-height: 1.05;
		letter-spacing: -0.03em;
		white-space: nowrap;
	}
	.dp-number .dp-say .dp-hd {
		font-weight: 500;
		letter-spacing: -0.01em;
	}
	.dp-sub {
		font-size: 7cqi;
		line-height: 1.25;
		color: var(--soft);
	}
	.dp-quote .dp-say::before {
		content: '“';
		height: 6.4cqi;
		color: var(--deep);
		font-weight: 700;
		font-size: 18cqi;
		line-height: 0.95;
	}
	.dp-one {
		display: none;
	}
	/* the picture brings the colour; until then there is none, so none can change */
	.dp.dp-late {
		--tint: oklch(0.955 0.003 270);
	}
	/* the title waits until it is known that no picture is kept, and then for one that is made at once */
	.dp-late :is(.dp-say, .dp-one) {
		opacity: 0;
	}
	.dp-late.dp-read :is(.dp-say, .dp-one) {
		opacity: 1;
		animation: late 0.2s 0.35s both;
	}
	@keyframes late {
		from {
			opacity: 0;
		}
	}

	/* the large card and laptop cards: more of the document, still large letters */
	@container (min-width: 260px) {
		.dp-row.dp-overlarge {
			display: none;
		}
		/* a long step ends with dots after two lines when another one is seen for it */
		.dp-brief .dp-cells {
			display: -webkit-box;
			-webkit-box-orient: vertical;
			-webkit-line-clamp: 2;
			line-clamp: 2;
			overflow: hidden;
		}
		.dp-page {
			top: 7cqi;
			padding: 5cqi 5.4cqi 5.4cqi;
		}
		.dp-page .dp-hd {
			font-size: calc(var(--hd) * 0.8cqi);
		}
		.dp-row {
			font-size: 5.2cqi;
			gap: 2.2cqi;
			margin-bottom: 1.8cqi;
		}
		.dp-dot {
			width: 1.6cqi;
			height: 1.6cqi;
			margin-top: 2.4cqi;
		}
		.dp-no {
			width: 6.8cqi;
			height: 6.8cqi;
			font-size: 4.4cqi;
			line-height: 6.8cqi;
		}
		.dp-ok {
			width: 3.8cqi;
			height: 2.1cqi;
			margin-top: 1.5cqi;
			border-width: 0 0 0.8cqi 0.8cqi;
		}
		.dp-box {
			width: 4.4cqi;
			height: 4.4cqi;
			margin-top: 1cqi;
			border-width: 0.8cqi;
		}
		.dp-stop {
			width: 3.4cqi;
			height: 3.4cqi;
			margin-top: 1.5cqi;
			border-width: 0.9cqi;
		}
		.dp-route .dp-row:not(:last-child)::after {
			left: 1.4cqi;
			top: 5.4cqi;
			bottom: -2.8cqi;
			width: 0.6cqi;
		}
		.dp-table .dp-row {
			padding-block: var(--pad-large);
			font-size: calc(var(--cell) * 0.78cqi);
		}
		.dp-table .dp-row.dp-names {
			font-size: calc(var(--cell) * 0.68cqi);
		}
		.dp-page > .dp-more {
			font-size: 4.6cqi;
		}
		.dp-steps .dp-more {
			padding-left: 9cqi;
		}
		.dp-table .dp-page > .dp-more {
			font-size: calc(var(--cell) * 0.68cqi);
		}
		.dp-page .dp-code {
			font-size: 4.6cqi;
		}
		.dp-say .dp-hd {
			font-size: calc(var(--hd) * 0.88cqi);
		}
		.dp-sub {
			font-size: 5.2cqi;
		}
		.dp-cmd {
			font-size: calc(var(--hd) * 0.8cqi);
		}
	}
	/* small cards: the term says enough, what follows it would only be cut */
	@container (max-width: 259px) {
		/* a page and an email keep letters that can be read; less of them is seen */
		.dp-document .dp-paper {
			inset-inline: 6cqi;
		}
		.dp-title,
		.dp-mail .dp-title {
			font-size: 7.6cqi;
		}
		.dp-text,
		.dp-mail .dp-text,
		.dp-to {
			font-size: 6.2cqi;
			line-height: 1.35;
		}
		.dp-row.dp-over,
		.dp-full {
			display: none;
		}
		.dp-short {
			display: inline;
		}
		.dp-detail .dp-cell:not(:first-child) {
			display: none;
		}
		/* a list uses the whole width, and no point takes the room of the next one */
		.dp:not(.dp-wide, .dp-table, .dp-code) .dp-page {
			left: 5cqi;
			right: 5cqi;
			top: 7cqi;
			padding: 4.6cqi 5cqi 5cqi;
		}
		/* the points were counted for this page; none of them moves out of sight */
		.dp:not(.dp-table, .dp-code) .dp-page {
			flex-wrap: nowrap;
		}
		.dp:not(.dp-table) .dp-page .dp-hd {
			margin-bottom: 1.8cqi;
		}
		.dp:not(.dp-table) .dp-row {
			margin-bottom: 1.5cqi;
		}
		.dp-row:not(.dp-value) .dp-cells,
		.dp:not(.dp-table) .dp-value .dp-cell:first-child {
			display: -webkit-box;
			-webkit-box-orient: vertical;
			-webkit-line-clamp: var(--clamp);
			line-clamp: var(--clamp);
			overflow: hidden;
		}
	}
	/* the narrow list: one thing, the figure or the heading, nothing else */
	@container (max-width: 120px) {
		.dp .dp-page,
		.dp .dp-say {
			display: none;
		}
		.dp-one {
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
		.dp-number .dp-one {
			white-space: nowrap;
			color: var(--deep);
		}
		/* the box itself cannot follow its own width, so the words bring the dark field */
		.dp-code .dp-one {
			background: oklch(0.27 0.03 var(--h));
			box-shadow: 0 0 0 100cqi oklch(0.27 0.03 var(--h));
			color: oklch(0.93 0.03 var(--h));
		}
	}
</style>
