<!-- Timetable: when it is, a chart of what overlaps, and every part with its time and room. -->
<script lang="ts">
	import { paint, type Colours, type Role } from '../colours';
	import { fit, shorten, words } from '../fitText';
	import MoreBands from '../MoreBands.svelte';
	import { clockOf, lanesOf } from '../timetableLanes';
	import type { InfoSize } from '../types';
	import type { TimetableInfo } from './timetable';

	let { data, size, colours }: { data: TimetableInfo; size: InfoSize; colours: Colours } = $props();

	const large = $derived(size === 'large');
	const items = $derived(data.items.slice(0, 8));
	const chart = $derived(large ? lanesOf(items) : undefined);
	const HEIGHT = $derived(chart ? Math.min(400, Math.max(200, chart.length * 2.6)) : 0);
	const ROLES: Role[] = ['a', 'b', 'c', 'd'];
	const tone = (i: number) => colours[ROLES[i % ROLES.length]];
	const time = (item: TimetableInfo['items'][number]) => [item.day, item.start].filter(Boolean).join(', ');
	const symbol = $derived(data.emoji ?? '🗓️');
</script>

{#if size === 'card'}
	<section class="ip-hero" style={paint(colours.main)}>
		<div class="side" style="{paint(colours.contrast)}right:0;width:calc(var(--u)*126)"><span class="emoji" style:--fs="74">{symbol}</span></div>
		<div class="card-words">
			{#if data.place}<div class="ip-t half loud clip" style:--lines="1" style:--fs={words(data.place, 16, 232)}>{shorten(data.place, words(data.place, 16, 232), 232, 1)}</div>{/if}
			<div class="ip-big" style:--fs={fit(data.when, 62, 232, 1, 26)}>{data.when}</div>
			{#if data.whenText}<div class="ip-t half" style:--fs={fit(data.whenText, 21, 236, 2, 14)}>{data.whenText}</div>{/if}
			{#if data.title}<div class="ip-t half clip what" style:--fs={words(data.title, 15.5, 232)}>{shorten(data.title, words(data.title, 15.5, 232), 232, 2)}</div>{/if}
		</div>
	</section>
{:else if size === 'watch'}
	<section class="ip-hero" style={paint(colours.main)}>
		<div class="side" style="{paint(colours.contrast)}right:0;width:calc(var(--u)*56)"><span class="emoji" style:--fs="34">{symbol}</span></div>
		<div class="watch-words">
			{#if data.place}<div class="ip-t half loud clip" style:--lines="1" style:--fs={words(data.place, 13, 106)}>{shorten(data.place, words(data.place, 13, 106), 106, 1)}</div>{/if}
			<div class="ip-big" style:--fs={fit(data.when, 33, 106, 1, 16)}>{data.when}</div>
			{#if data.whenText}<div class="ip-t half clip" style:--lines="1" style:--fs={words(data.whenText, 13, 106)}>{shorten(data.whenText, words(data.whenText, 13, 106), 106, 1)}</div>{/if}
		</div>
	</section>
{:else}
	<section class="band first {size}" style={paint(colours.main)}>
		<div class="slant" style={paint(colours.contrast)}></div>
		<span class="emoji symbol" style:--fs={large ? 130 : 48}>{symbol}</span>
		<div class="words">
			{#if data.place}<div class="ip-t half loud" style:--fs={words(data.place, large ? 21 : 14, large ? 208 : 106)}>{data.place}</div>{/if}
			<div class="ip-big" style:--fs={fit(data.when, large ? 88 : 40, large ? 215 : 110, 1, large ? 34 : 18)}>{data.when}</div>
			{#if data.whenText}<div class="ip-t bold" style:--fs={words(data.whenText, large ? 25 : 15, large ? 208 : 106)}>{data.whenText}</div>{/if}
			{#if data.title && large}<div class="ip-t half" style:--fs={words(data.title, 18, 208)}>{data.title}</div>{/if}
		</div>
	</section>
	<div class="rest">
		{#if chart}
			<section class="band" style={paint(colours.main, 'second')}>
				{#if data.itemsTitle}<div class="title" style:--fs={words(data.itemsTitle, 27, 370)}>{data.itemsTitle}</div>{/if}
				<div class="chart" style="height:calc(var(--u)*{HEIGHT})">
					{#each chart.hours as hour (hour)}
						<div class="hour ip-t" style="--fs:13;top:{((hour - chart.start) / chart.length) * 100}%">{clockOf(hour)}</div>
					{/each}
					{#each chart.slots as slot (slot.at)}
						{@const tall = ((slot.to - slot.from) / chart.length) * HEIGHT}
						<div
							class="slot bold ip-t"
							style="{paint(tone(slot.at))}top:{(slot.from / chart.length) * 100}%;height:calc({((slot.to - slot.from) / chart.length) * 100}% - var(--u)*4);left:calc(var(--u)*52 + (100% - var(--u)*52)*{slot.lane / slot.lanes});width:calc((100% - var(--u)*52)/{slot.lanes} - var(--u)*4)"
						>
							{#if slot.lanes === 1 && tall > 38}<span class="clip" style:--lines={Math.max(1, Math.floor(tall / 26))} style="font-size:calc(var(--u)*17)">{items[slot.at].title}</span>
							{:else}<span style="font-size:calc(var(--u)*{Math.min(26, Math.max(11, tall - 8))})">{slot.at + 1}</span>{/if}
						</div>
					{/each}
				</div>
				{#if data.note}<div class="ip-t ip-top" style:--fs={words(data.note, 18, 370)}>{data.note}</div>{/if}
			</section>
		{/if}
		{#each items as item, i (i)}
			<section class="band item {size}" style={paint(tone(i))}>
				{#if large}
					{#if chart}<div class="ip-big nr" style:--fs="48">{i + 1}</div>{/if}
					<div>
						{#if !chart && time(item)}<div class="ip-big" style:--fs={fit(time(item), 34, 370, 1, 20)}>{time(item)}</div>{/if}
						<div class="ip-t bold" style:--fs={words(item.title, 21, chart ? 310 : 370)}>{item.title}</div>
						{#if chart || item.place}<div class="ip-t half" style:--fs={words([chart ? item.start : '', item.place].filter(Boolean).join(', '), 16, chart ? 310 : 370)}>{[chart ? item.start : '', item.place].filter(Boolean).join(', ')}</div>{/if}
					</div>
				{:else}
					{#if time(item)}<div class="ip-big" style:--fs={fit(time(item), 21, 150, 1, 13)}>{time(item)}</div>{/if}
					<div class="ip-t half" style:--fs={words(item.title, 14, 150)}>{item.title}</div>
				{/if}
			</section>
		{/each}
		<MoreBands bands={data.more} {size} {colours} from={items.length} />
	</div>
{/if}

<style>
	.card-words {
		display: grid;
		align-content: center;
		gap: calc(var(--u) * 5);
		width: calc(var(--u) * 268);
		height: 100%;
		padding-inline: calc(var(--u) * 24) calc(var(--u) * 6);
	}
	.what {
		margin-top: calc(var(--u) * 16);
	}
	.watch-words {
		display: grid;
		align-content: center;
		gap: calc(var(--u) * 2);
		width: calc(var(--u) * 126);
		height: 100%;
		padding-inline: calc(var(--u) * 13) calc(var(--u) * 4);
	}
	.first.large {
		min-height: calc(var(--u) * 420);
		display: grid;
		align-content: end;
	}
	.first.watchLarge {
		min-height: calc(var(--u) * 200);
		display: grid;
		align-content: end;
	}
	.slant {
		position: absolute;
		inset: 0;
		background: var(--bg);
		clip-path: polygon(calc(100% - var(--u) * 97) 0, 100% 0, 100% 100%, calc(100% - var(--u) * 157) 100%);
	}
	.watchLarge .slant {
		clip-path: polygon(calc(100% - var(--u) * 40) 0, 100% 0, 100% 100%, calc(100% - var(--u) * 72) 100%);
	}
	.symbol {
		position: absolute;
		right: calc(var(--u) * 8);
		top: calc(var(--u) * 96);
	}
	.watchLarge .symbol {
		right: calc(var(--u) * 5);
		top: calc(var(--u) * 44);
	}
	.words {
		position: relative;
		display: grid;
		gap: calc(var(--u) * 5);
		max-width: calc(var(--u) * 212);
	}
	.watchLarge .words {
		max-width: calc(var(--u) * 110);
		gap: calc(var(--u) * 2);
	}
	.chart {
		position: relative;
	}
	.hour {
		position: absolute;
		inset-inline: 0;
		padding-top: calc(var(--u) * 3);
		border-top: calc(var(--u) * 2) dashed color-mix(in srgb, var(--ink), transparent 78%);
	}
	.slot {
		position: absolute;
		display: grid;
		align-content: center;
		overflow: hidden;
		padding-inline: calc(var(--u) * 11);
		border-radius: calc(var(--u) * 12);
		background: var(--bg);
		color: var(--ink);
		line-height: 1.2;
	}
	.item.large {
		display: flex;
		align-items: center;
		gap: calc(var(--u) * 16);
		padding-block: calc(var(--u) * 16);
	}
	.item.watchLarge {
		padding-block: calc(var(--u) * 10);
	}
	.nr {
		flex: none;
		min-width: calc(var(--u) * 40);
	}
	.ip-top {
		margin-top: calc(var(--u) * 12);
	}
</style>
