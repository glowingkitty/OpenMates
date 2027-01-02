<!-- YesNo: the answer as one big word, the reason below it, and the hours as bars with the good ones loud. -->
<script lang="ts">
	import { paint, type Colours } from '../colours';
	import { fit, wide, words } from '../fitText';
	import MoreBands from '../MoreBands.svelte';
	import { stacked } from '../stack';
	import type { InfoSize } from '../types';
	import { fewer, marked, type YesNoInfo } from './yesno';

	let { data, size, colours }: { data: YesNoInfo; size: InfoSize; colours: Colours } = $props();

	const large = $derived(size === 'large');
	const hours = $derived((data.hours?.length ?? 0) >= 3 ? (data.hours ?? []) : []);

	/** Width of all bars, height of the highest one, and how many there are, in units of the drawing. */
	const CHART = { card: { width: 364, height: 82, most: 12 }, large: { width: 378, height: 176, most: 14 }, watchLarge: { width: 152, height: 56, most: 6 } } as const;
	const GAP = 5;
	/** Smaller than this a number below or above a bar is not readable. */
	const LEAST = 10;

	/** Beside the symbol; it is larger when no hours stand below. */
	const beside = $derived(!data.emoji ? 312 : hours.length ? 236 : 206);
	/** A short answer stands on one line, a long one on two; the reason below it keeps its room. */
	const short = $derived(fit(data.answer, 96, beside, 1, 12) >= 72);
	const card = $derived(
		hours.length
			? stacked({ height: 116, gap: 5 }, { text: data.answer, width: beside, most: 70, lines: 1, least: 24 }, { text: data.reason, width: beside, settings: [[19, 2, 15], [16, 3, 14]] })
			: stacked(
					{ height: 208, gap: 12 },
					{ text: data.answer, width: beside, most: short ? 96 : 72, lines: short ? 1 : 2, least: 40 },
					{ text: data.reason, width: beside, settings: [[23, 2, 19], [19, 3, 16], [16, 3, 14]] }
				)
	);
	const watch = $derived(
		stacked(
			{ height: 90, gap: 4 },
			{ text: data.answer, width: data.emoji ? 104 : 156, most: 34, lines: 2, least: 18, beside: data.emoji ? 42 : 0 },
			{ text: data.reason, width: 156, settings: [[14, 2, 12], [12, 3, 11], [11, 3, 10.5]] }
		)
	);

	const chart = $derived.by(() => {
		if (size === 'watch' || !hours.length) return undefined;
		const { width, height, most } = CHART[size];
		const shown = fewer(hours, most);
		const slot = (width - GAP * (shown.length - 1)) / shown.length;
		const [low, high] = [Math.min(...shown.map((h) => h.v)), Math.max(...shown.map((h) => h.v))];
		const label = large ? 14.5 : size === 'card' ? 13.5 : 12;
		/** Every hour has its number while there is room, else every second one, and so on. */
		const longest = Math.max(...shown.map((h) => wide(h.at)));
		let every = 1;
		while (every < shown.length && fitted(longest, slot * every + GAP * (every - 1)) < LEAST) every += 1;
		const room = slot * every + GAP * (every - 1);
		const marks = large ? marked(shown) : new Set<number>();
		return {
			height,
			bars: shown.map((h, i) => {
				const own = marks.has(i) && h.text ? fitted(wide(h.text), slot + GAP) : 0;
				return { ...h, tall: high > low ? 0.24 + (0.76 * (h.v - low)) / (high - low) : 0.6, value: own >= LEAST ? h.text : undefined, fs: Math.min(own, label) };
			}),
			every,
			fs: Math.min(label, fitted(longest, room))
		};
	});
	/** The largest size at which a text of this many letters fits on one line. */
	function fitted(letters: number, width: number): number {
		return Math.floor((width / (letters * 0.62)) * 2) / 2;
	}
</script>

{#snippet bars()}
	{#if chart}
		<div class="chart" style="--n:{chart.bars.length};--tall:{chart.height}">
			{#each chart.bars as bar, i (i)}
				<div class="slot">
					{#if bar.value}<span class="ip-t value" class:half={bar.good} style:--fs={bar.fs}>{bar.value}</span>{/if}
					<i class:good={bar.good} style:--part={bar.tall}></i>
				</div>
			{/each}
			{#each chart.bars as bar, i (i)}
				{#if i % chart.every === 0}
					<span class="ip-t at" class:half={bar.good} class:start={chart.every > 1} style="--fs:{chart.fs};grid-column:{i + 1} / span {Math.min(chart.every, chart.bars.length - i)}">{bar.at}</span>
				{/if}
			{/each}
		</div>
	{/if}
{/snippet}

{#if size === 'card'}
	<section class="ip-hero" style={paint(colours.main)}>
		<div class="card-in" class:alone={!chart}>
			<div class="say">
				<div class="ip-big loud" style:--fs={card.size}>{data.answer}</div>
				{#each card.small as reason, i (i)}{#if reason}<div class="ip-t half clip" style:--lines={reason.lines} style:--fs={reason.size}>{reason.text}</div>{/if}{/each}
			</div>
			{#if data.emoji}<span class="emoji" style:--fs={chart ? 74 : 104}>{data.emoji}</span>{/if}
		</div>
		{@render bars()}
	</section>
{:else if size === 'watch'}
	<section class="ip-hero watch-hero" style={paint(colours.main)}>
		<div class="watch-in">
			<div class="row">
				<div class="ip-big loud grow" style:--fs={watch.size}>{data.answer}</div>
				{#if data.emoji}<span class="emoji" style:--fs="38">{data.emoji}</span>{/if}
			</div>
			{#each watch.small as reason, i (i)}{#if reason}<div class="ip-t half clip" style:--lines={reason.lines} style:--fs={reason.size}>{reason.text}</div>{/if}{/each}
		</div>
	</section>
{:else}
	<section class="band first" style={paint(colours.main)}>
		<div>
			<div class="row">
				<div class="ip-big loud grow" style:--fs={fit(data.answer, large ? 116 : 38, large ? (data.emoji ? 232 : 370) : data.emoji ? 96 : 150, 2, large ? 58 : 20)}>{data.answer}</div>
				{#if data.emoji}<span class="emoji" style:--fs={large ? 112 : 40}>{data.emoji}</span>{/if}
			</div>
			{#if data.reason}<div class="ip-t half ip-under" style:--fs={words(data.reason, large ? 27 : 14.5, large ? 370 : 150)}>{data.reason}</div>{/if}
			{@render bars()}
		</div>
	</section>
	{#if data.more?.length}<div class="rest"><MoreBands bands={data.more} {size} {colours} from={0} before={colours.main.bg} /></div>{/if}
{/if}

<style>
	.ip-hero {
		display: flex;
		flex-direction: column;
		padding: calc(var(--u) * 16) calc(var(--u) * 18) calc(var(--u) * 10);
	}
	.watch-hero {
		padding: 0;
	}
	.card-in {
		flex: 1;
		min-height: 0;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: calc(var(--u) * 14);
		padding-left: calc(var(--u) * 4);
	}
	/* The corner is for the button around the picture. */
	.card-in .emoji {
		padding: calc(var(--u) * 26) calc(var(--u) * 6) 0 0;
	}
	.say {
		min-width: 0;
		display: grid;
		gap: calc(var(--u) * 5);
	}
	.alone .say {
		gap: calc(var(--u) * 12);
	}
	.watch-in {
		height: calc(var(--u) * 98);
		padding-inline: calc(var(--u) * 13);
		display: grid;
		align-content: center;
		gap: calc(var(--u) * 4);
	}
	.row {
		display: flex;
		align-items: center;
		gap: calc(var(--u) * 8);
	}
	.grow {
		flex: 1;
		min-width: 0;
	}
	.ip-under {
		margin-top: calc(var(--u) * 12);
	}
	:global(.watchLarge) .ip-under {
		margin-top: calc(var(--u) * 5);
	}
	.chart {
		display: grid;
		grid-template-columns: repeat(var(--n), minmax(0, 1fr));
		column-gap: calc(var(--u) * 5);
		row-gap: calc(var(--u) * 5);
	}
	:global(.large) .chart {
		margin-top: calc(var(--u) * 30);
	}
	:global(.watchLarge) .chart {
		margin-top: calc(var(--u) * 12);
	}
	.slot {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: flex-end;
		gap: calc(var(--u) * 4);
		min-width: 0;
		min-height: calc(var(--u) * var(--tall));
	}
	.slot i {
		width: 100%;
		height: calc(var(--u) * var(--tall) * var(--part));
		border-radius: calc(var(--u) * 8);
		background: var(--second);
	}
	.slot i.good {
		background: var(--strong);
	}
	.value,
	.at {
		white-space: nowrap;
		text-align: center;
	}
	.value {
		margin-inline: calc(var(--u) * -3);
	}
	.at.start {
		text-align: start;
	}
	/* Nothing further below or beside: on a wide screen it takes both columns. */
	.first:only-child {
		grid-column: 1 / -1;
	}
</style>
