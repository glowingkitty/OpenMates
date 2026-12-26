<!-- Number: one number set as large as its place allows, the line that belongs to it below, and bars for what it is compared to. Alone it is a statement. -->
<script lang="ts">
	import { paint, type Colours } from '../colours';
	import { readable } from '../fitBox';
	import { fit, linesOf, wide } from '../fitText';
	import MoreBands from '../MoreBands.svelte';
	import Statement from '../Statement.svelte';
	import type { InfoSize } from '../types';
	import { askedOf, lengths, type NumberInfo } from './number';

	let { data, size, colours }: { data: NumberInfo; size: InfoSize; colours: Colours } = $props();

	const large = $derived(size === 'large');
	const still = $derived(size === 'card' || size === 'watch');
	/** One thing alone compares nothing. */
	const items = $derived((data.compared?.length ?? 0) > 1 ? (data.compared ?? []).slice(0, 4) : []);
	const bars = $derived(lengths(items.map((item) => item.v)));
	const asked = $derived(askedOf(data.value, items));
	const more = $derived(still ? [] : (data.more ?? []));

	/** Width for words in units of the drawing; `head` leaves the top right corner free. */
	const width = $derived({ watch: 160, card: 356, watchLarge: 150, large: 376 }[size]);
	const head = $derived({ watch: 138, card: 300, watchLarge: 150, large: 376 }[size]);
	const title = $derived(fit(data.title, { watch: 13, card: 18, watchLarge: 14, large: 22 }[size], head, 2, { watch: 11, card: 14, watchLarge: 12, large: 17 }[size]));
	const twoLines = $derived(linesOf(data.title, title, head) > 1);
	const most = $derived(
		size === 'watch' ? (twoLines ? 27 : 34)
			: size === 'card' ? (twoLines ? 44 : 60)
				: large ? 92 : 36
	);
	const value = $derived(fit(data.value, most, head, 1, 12));

	/** Letters and thickness of the bars: the more there are, the slimmer they stand on a card. */
	const label = $derived(large ? 20 : size === 'watchLarge' ? 13.5 : [15.5, 14, 13][Math.max(0, items.length - 2)]);
	const thick = $derived(large ? [54, 40, 32][Math.max(0, items.length - 2)] : size === 'watchLarge' ? 13 : [22, 11, 6][Math.max(0, items.length - 2)]);
	const amount = (text: string): number => fit(text, label, width * 0.45, 1, 10);
	const beside = (text: string): number => width - 10 - Math.min(width * 0.45, wide(text) * amount(text) * 0.64);
</script>

{#if items.length}
	<section class="{still ? 'ip-hero' : 'band'} first {size}" class:sole={!more.length} style={paint(colours.main)}>
		<div class="words">
			{#if data.emoji && !still}<div class="emoji" style:--fs={large ? 96 : 44}>{data.emoji}</div>{/if}
			<div class="ip-big loud" style:--fs={value}>{data.value}</div>
			<div class="ip-t half clip head" style:--fs={title} style:max-width="calc(var(--u) * {head})">{data.title}</div>
			{#if data.text && !still}
				<div class="ip-t clip note" style:--lines={large ? 6 : 4} style:--fs={fit(data.text, large ? 20 : 13.5, width, 3, large ? 17 : 13)}>{data.text}</div>
			{/if}
		</div>
		<div class="bars">
			{#each items as item, i (i)}
				{@const name = still ? { text: item.name, size: fit(item.name, label, beside(item.text), 1, 11) } : readable(item.name, label, beside(item.text), large ? 15 : 11, 2)}
				<div>
					{#if size !== 'watch'}
						<div class="pair half">
							<span class="ip-t clip" style:--lines={still ? 1 : 2} style:--fs={name.size}>{name.text}</span>
							<span class="ip-t amount" style:--fs={amount(item.text)}>{item.text}</span>
						</div>
					{/if}
					<div class="track" style:--thick={size === 'watch' ? (items.length > 2 ? 5 : 8) : thick}>
						<i data-testid="tl-info-bar" data-asked={i === asked} class:asked={i === asked} style:width="{bars[i]}%"></i>
					</div>
				</div>
			{/each}
		</div>
	</section>
{:else}
	<Statement title={data.title} say={data.value} text={data.text} emoji={data.emoji} sole={!more.length} {size} {colours} />
{/if}

{#if more.length}
	<div class="rest"><MoreBands bands={more} {size} {colours} from={0} /></div>
{/if}

<style>
	.ip-hero {
		display: grid;
		align-content: center;
		gap: calc(var(--u) * 12);
		padding: calc(var(--u) * 16) calc(var(--u) * 22);
	}
	/* The bars keep to the bottom, the words to the top. */
	.card {
		align-content: space-between;
	}
	.watch {
		gap: calc(var(--u) * 6);
		padding: calc(var(--u) * 8) calc(var(--u) * 11);
	}
	.words {
		display: grid;
		gap: calc(var(--u) * 4);
		min-width: 0;
	}
	.watch .words {
		gap: calc(var(--u) * 1);
	}
	.large .words {
		gap: calc(var(--u) * 10);
	}
	.ip-big {
		white-space: nowrap;
	}
	.note {
		margin-top: calc(var(--u) * 6);
	}
	.bars {
		display: grid;
		gap: calc(var(--u) * 7);
		min-width: 0;
	}
	.watch .bars {
		gap: calc(var(--u) * 3);
	}
	.large .bars {
		gap: calc(var(--u) * 20);
		margin-top: calc(var(--u) * 30);
	}
	.watchLarge .bars {
		gap: calc(var(--u) * 10);
		margin-top: calc(var(--u) * 12);
	}
	.pair {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: calc(var(--u) * 10);
		margin-bottom: calc(var(--u) * 3);
	}
	.large .pair {
		margin-bottom: calc(var(--u) * 8);
	}
	.pair span {
		min-width: 0;
	}
	.pair .amount {
		flex: none;
		white-space: nowrap;
	}
	.track {
		position: relative;
		height: calc(var(--u) * var(--thick));
		border-radius: calc(var(--u) * min(var(--thick) * 0.32, 16));
		background: var(--second);
		overflow: hidden;
	}
	.track i {
		position: absolute;
		inset-block: 0;
		inset-inline-start: 0;
		border-radius: inherit;
		background: color-mix(in srgb, var(--ink) 55%, var(--second));
	}
	/* What was asked about is the loud one. */
	.track i.asked {
		background: var(--strong);
	}
	.sole {
		grid-column: 1 / -1;
	}
</style>
