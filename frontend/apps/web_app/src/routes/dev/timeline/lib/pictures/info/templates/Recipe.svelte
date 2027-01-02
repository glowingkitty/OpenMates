<!-- Recipe: the dish, how long it takes, and what goes in. -->
<script lang="ts">
	import { paint, type Colours } from '../colours';
	import { fit, settled, shorten, words } from '../fitText';
	import MoreBands from '../MoreBands.svelte';
	import type { InfoSize } from '../types';
	import { dishSymbol } from '../dish';
	import type { RecipeInfo } from './recipe';

	let { data, size, colours }: { data: RecipeInfo; size: InfoSize; colours: Colours } = $props();

	const large = $derived(size === 'large');
	const parts = $derived(data.parts ?? []);
	const symbols = $derived(parts.flatMap((part) => (part.emoji ? [part.emoji] : [])).slice(0, 3));
	const dish = $derived(data.emoji ?? dishSymbol(data.title) ?? '🍽️');
	const TILES = ['main', 'contrast', 'b', 'a'] as const;
	/** The part of an hour as the filled part of the ring; longer than an hour is a full ring. */
	const RING = 2 * Math.PI * 70;
	const filled = $derived(data.time?.minutes ? Math.min(1, data.time.minutes / 60) * RING : RING);
</script>

{#if size === 'card'}
	<section class="ip-hero" style={paint(colours.main)}>
		<div class="side" style="{paint(colours.main, 'second')}left:0;width:calc(var(--u)*166)"><span class="emoji" style:--fs="108">{dish}</span></div>
		<div class="card-words">
			<div class="ip-big title-in clip corner" style:--lines="3" style:--fs={fit(data.title, 25, 158, 3, 18)}>{shorten(data.title, fit(data.title, 25, 158, 3, 18), 158, 3)}</div>
			{#if data.time}
				<div>
					<div class="ip-big loud" style:--fs={fit(data.time.value, symbols.length ? 58 : 68, 180)}>{data.time.value}</div>
					<div class="ip-t half" style:--fs={words(data.time.unit, 17, 192)}>{data.time.unit}</div>
				</div>
			{:else if data.text}<div class="ip-t half clip" style:--lines="3" style:--fs={words(data.text, 16, 192)}>{shorten(data.text, words(data.text, 16, 192), 192, 3)}</div>{/if}
			{#if symbols.length}<div class="emoji" style:--fs="28">{symbols.join(' ')}</div>{/if}
		</div>
	</section>
{:else if size === 'watch'}
	{@const title = settled(data.title, 95, [14.5, 2, 12.5], [15, data.time ? 3 : 5, 11])}
	<section class="ip-hero" style={paint(colours.main)}>
		<div class="side" style="{paint(colours.main, 'second')}left:0;width:calc(var(--u)*70)"><span class="emoji" style:--fs="46">{dish}</span></div>
		<div class="watch-words">
			<div class="ip-big title-in clip" style:--lines={title.lines} style:--fs={title.size}>{title.text}</div>
			{#if data.time}
				<div class="time"><span class="ip-big loud" style:--fs={fit(data.time.value, 32, 46, 1, 18)}>{data.time.value}</span> <span class="ip-t half" style:--fs={words(data.time.unit, 12, 48)}>{data.time.unit}</span></div>
			{/if}
		</div>
	</section>
{:else}
	<section class="band first stays centre" style={paint(colours.main, 'second')}>
		<div>
			<div class="emoji" style:--fs={large ? 180 : 78}>{dish}</div>
			<div class="ip-big" style:--fs={fit(data.title, large ? 52 : 23, large ? 370 : 150, 3, large ? 30 : 17)}>{data.title}</div>
			{#if data.text}<div class="ip-t half loud ip-under" style:--fs={words(data.text, large ? 21 : 14, large ? 370 : 150)}>{data.text}</div>{/if}
		</div>
	</section>
	<div class="rest">
		{#if data.time || data.serves}
			<section class="band" style={paint(colours.a)}>
				<div class="ip-when">
					{#if data.time}
						<div class="ring">
							<svg viewBox="0 0 160 160" aria-hidden="true">
								<circle cx="80" cy="80" r="70" fill="none" stroke="var(--field)" stroke-width="16" />
								<circle cx="80" cy="80" r="70" fill="none" stroke="var(--strong)" stroke-width="16" stroke-linecap="round" stroke-dasharray="{filled} {RING}" transform="rotate(-90 80 80)" />
							</svg>
							<div>
								<div class="ip-big" style:--fs={fit(data.time.value, large ? 50 : 32, large ? 104 : 66, 1, 14)}>{data.time.value}</div>
								<div class="ip-t half" style:--fs={fit(data.time.unit, large ? 16 : 11, large ? 104 : 72, 1, 9)}>{data.time.unit}</div>
							</div>
						</div>
					{/if}
					{#if data.serves}
						<div>
							<div class="ip-t half" style:--fs={words(data.serves, large ? 21 : 14.5, !large ? 150 : data.time ? 200 : 370)}>{data.serves}</div>
							{#if data.servesText && large}<div class="ip-t ip-under" style:--fs={words(data.servesText, 18, data.time ? 200 : 370)}>{data.servesText}</div>{/if}
						</div>
					{/if}
				</div>
			</section>
		{/if}
		{#if parts.length}
			<section class="band" style={paint(colours.main)}>
				{#if data.partsTitle}<div class="title" style:--fs={words(data.partsTitle, large ? 27 : 15.5, large ? 370 : 150)}>{data.partsTitle}</div>{/if}
				{#if large}
					<div class="tiles">
						{#each parts as part, i (i)}
							<div class="tile part" style="{paint(colours[TILES[i % 4]])}background:var(--second)">
								{#if part.emoji}<div class="emoji" style:--fs="60">{part.emoji}</div>{/if}
								<div class="ip-t half" style:--fs={fit(part.name, 20, 138, 3, 15)}>{part.name}</div>
								{#if part.amount}<div class="ip-t" style:--fs={words(part.amount, 15, 138)}>{part.amount}</div>{/if}
							</div>
						{/each}
					</div>
				{:else if symbols.length === parts.slice(0, 3).length}<div class="emoji" style:--fs="36">{symbols.join(' ')}</div>
				{:else}
					{#each parts.slice(0, 6) as part, i (i)}<div class="ip-t half ip-line" style:--fs={words(part.name, 14, 150)}>{part.name}</div>{/each}
				{/if}
			</section>
		{/if}
		<MoreBands bands={data.more} {size} {colours} from={-1} />
	</div>
{/if}

<style>
	.title-in {
		letter-spacing: -0.02em;
		line-height: 1.1;
	}
	.card-words {
		position: absolute;
		inset: 0 calc(var(--u) * 14) 0 calc(var(--u) * 186);
		display: grid;
		align-content: center;
		gap: calc(var(--u) * 12);
	}
	/* The corner beside the first line is for the button around the picture. */
	.corner {
		padding-right: calc(var(--u) * 40);
	}
	.watch-words {
		position: absolute;
		inset: 0 calc(var(--u) * 7) 0 calc(var(--u) * 80);
		display: grid;
		align-content: center;
		gap: calc(var(--u) * 5);
	}
	.centre {
		text-align: center;
	}
	.ip-under {
		margin-top: calc(var(--u) * 9);
	}
	.ip-when {
		display: flex;
		align-items: center;
		gap: calc(var(--u) * 22);
	}
	:global(.watchLarge) .ip-when {
		display: grid;
		justify-items: center;
		gap: calc(var(--u) * 8);
	}
	.ring {
		position: relative;
		flex: none;
		width: calc(var(--u) * 150);
		aspect-ratio: 1;
		display: grid;
		place-items: center;
		text-align: center;
	}
	:global(.watchLarge) .ring {
		width: calc(var(--u) * 104);
	}
	.ring svg {
		position: absolute;
		inset: 0;
	}
	.ring > div {
		position: relative;
	}
	.part {
		display: grid;
		align-content: center;
		gap: calc(var(--u) * 5);
		text-align: center;
	}
	.ip-line {
		padding-block: calc(var(--u) * 3);
	}
</style>
