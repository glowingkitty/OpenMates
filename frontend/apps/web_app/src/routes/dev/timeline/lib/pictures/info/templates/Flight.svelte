<!-- Flight: the two halves of a journey, light and dusk, with the two times set largest. -->
<script lang="ts">
	import { paint, type Colours } from '../colours';
	import { fit, words } from '../fitText';
	import MoreBands from '../MoreBands.svelte';
	import type { InfoSize } from '../types';
	import type { FlightInfo } from './flight';

	let { data, size, colours }: { data: FlightInfo; size: InfoSize; colours: Colours } = $props();

	const large = $derived(size === 'large');
	const small = $derived(size === 'watch' || size === 'watchLarge');
	/** Width of one half in units of the drawing, and the sizes that fit it for both halves alike. */
	const half = $derived(small ? 83 : large ? 195 : 180);
	const both = (read: (end: FlightInfo['from']) => string, most: number, lines = 1, least = 11): number =>
		Math.min(...[data.from, data.to].map((end) => fit(read(end), most, half, lines, least)));
	const time = $derived(both((e) => e.time, small ? 28 : large ? 66 : 56, 1, 15));
	const name = $derived(both((e) => e.name, small ? 13.5 : large ? 21 : 18, 2));
	const points = $derived([data.from.name, ...(data.stops ?? []), data.to.name].slice(0, 5));
	const STEP = 340;
	const leg = $derived(STEP / (points.length - 1));
</script>

{#snippet end(at: FlightInfo['from'], tone: 'a' | 'b')}
	<div class="ip-end" style="{paint(colours[tone])}--glow:{colours.main.second}" class:dusk={tone === 'b'}>
		<div class="words">
			<div class="ip-t half clip" style:--fs={name}>{at.name}</div>
			<div class="ip-big" style:--fs={time}>{at.time}</div>
			{#if at.day && !small}<div class="ip-t half clip" style:--fs={fit(at.day, large ? 18 : 14.5, half, 2, 12)}>{at.day}</div>{/if}
		</div>
	</div>
{/snippet}

<section class="ip-hero first {size}">
	<div class="ends">
		{@render end(data.from, 'a')}
		{@render end(data.to, 'b')}
	</div>
	{#if size !== 'watch'}
		<svg class="town" viewBox="0 0 430 60" preserveAspectRatio="none" aria-hidden="true">
			<path d="M0 60V38h26V26h20v12h22V18h8V4h4v14h8v20h30V30h24v14h26V34h20v10h27v16z" fill={colours.a.ink} opacity=".32" />
			<path d="M215 60V36h16l12-22 12 22h18V24h22v14h14l9-26 9 26h16V20h26v22h20V32h26v12h15v16z" fill={colours.b.bg} opacity=".55" />
		</svg>
		{#if data.price}<span class="price ip-t bold" style:--fs={fit(data.price, large ? 26 : small ? 17 : 17, small ? 90 : 170)}>{data.price}</span>{/if}
	{/if}
</section>

{#if large || size === 'watchLarge'}
	<div class="rest">
		{#if data.way || data.stops?.length}
			<section class="band" style={paint(colours.contrast)}>
				{#if data.way}<div class="ip-t half" class:loud={small} style:--fs={words(data.way, small ? 17 : 21, small ? 150 : 370)}>{data.way}</div>{/if}
				{#if large}
					<svg class="way" viewBox="0 0 378 84" aria-hidden="true">
						{#each points.slice(1) as _, i (i)}
							<path d="M{19 + i * leg + 12} 66C{19 + (i + 0.3) * leg} 0 {19 + (i + 0.7) * leg} 0 {19 + (i + 1) * leg - 12} 66" fill="none" stroke="var(--strong)" stroke-width="6" stroke-linecap="round" />
						{/each}
						{#each points as _, i (i)}<circle cx={19 + i * leg} cy="68" r="10" fill="var(--ink)" />{/each}
					</svg>
					<div class="ip-names ip-t half" style:--fs={Math.min(...points.map((point) => words(point, points.length > 3 ? 14 : 17, 370 / points.length - 8)))}>
						{#each points as point, i (i)}<span>{point}</span>{/each}
					</div>
				{:else if data.stops?.length}<div class="ip-t half" style:--fs={words(data.stops.join(', '), 14.5, 150)}>{data.stops.join(', ')}</div>{/if}
			</section>
		{/if}
		<MoreBands bands={data.more} {size} {colours} from={0} />
	</div>
{/if}

<style>
	.ip-hero.large {
		min-height: calc(var(--u) * 420);
	}
	.ip-hero.watchLarge {
		height: calc(var(--u) * 200);
	}
	.ends {
		position: absolute;
		inset: 0;
		display: grid;
		grid-template-columns: 1fr 1fr;
	}
	.ip-end {
		display: grid;
		align-content: center;
		min-width: 0;
		padding-inline: calc(var(--u) * 8);
		background: linear-gradient(var(--bg), var(--second) 74%, color-mix(in srgb, var(--second), white 45%));
		color: var(--ink);
		text-align: center;
	}
	.ip-end.dusk {
		background: linear-gradient(var(--bg), var(--second) 74%, var(--glow));
	}
	.watch .ip-end,
	.watchLarge .ip-end {
		padding-inline: calc(var(--u) * 4);
	}
	.watchLarge .words {
		padding-top: calc(var(--u) * 24);
	}
	.words {
		position: relative;
		z-index: 1;
		display: grid;
		gap: calc(var(--u) * 5);
		padding-top: calc(var(--u) * 6);
	}
	.large .words {
		padding-top: calc(var(--u) * 46);
	}
	.watch .words {
		gap: 0;
		padding: 0;
	}
	.town {
		position: absolute;
		left: 0;
		bottom: 0;
		width: 100%;
		height: calc(var(--u) * 50);
	}
	.large .town {
		height: calc(var(--u) * 84);
	}
	.watchLarge .town {
		height: calc(var(--u) * 34);
	}
	.price {
		position: absolute;
		z-index: 2;
		left: 50%;
		top: calc(var(--u) * 14);
		transform: translateX(-50%);
		padding: calc(var(--u) * 6) calc(var(--u) * 16);
		border-radius: 99px;
		background: #fff;
		color: #17191e;
		white-space: nowrap;
	}
	.large .price {
		top: calc(var(--u) * 92);
		padding: calc(var(--u) * 9) calc(var(--u) * 24);
	}
	.watchLarge .price {
		top: calc(var(--u) * 34);
		padding: calc(var(--u) * 3) calc(var(--u) * 13);
	}
	.way {
		display: block;
		width: 100%;
		margin-top: calc(var(--u) * 18);
	}
	.ip-names {
		display: flex;
		justify-content: space-between;
		gap: calc(var(--u) * 8);
		margin-top: calc(var(--u) * 8);
	}
	.ip-names span {
		flex: 1 1 0;
		min-width: 0;
		text-align: center;
	}
	.ip-names span:first-child {
		text-align: start;
	}
	.ip-names span:last-child {
		text-align: end;
	}
</style>
