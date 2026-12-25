<!-- MoreBands: the further parts of a large picture, each on its own colour. The same for every template. -->
<script lang="ts">
	import { bandRoles } from './bandRoles';
	import { paint, type Colours } from './colours';
	import { fit, wide, words } from './fitText';
	import type { Band, InfoSize } from './types';

	let {
		bands = [],
		size,
		colours,
		from,
		before
	}: {
		bands?: Band[];
		size: InfoSize;
		colours: Colours;
		/** How many of the changing colours the template has used before these parts. */
		from: number;
		/** The ground of the part above these, so that the first one differs from it. */
		before?: string;
	} = $props();

	const large = $derived(size === 'large');
	const shown = $derived(bands.slice(0, large ? 6 : 4));
	const roles = $derived(bandRoles(colours, shown.length, from, before));
	/** Room for words in units of the drawing. */
	const width = $derived(large ? 370 : 150);
	/** Beside a symbol, beside a value, and in a tile. */
	const beside = (emoji?: string) => (emoji ? width - (large ? 100 : 44) : width);
	const next = (value: string | undefined, fs: number) => (value ? Math.max(width / 3, width - 12 - wide(value) * fs * 0.62) : width);
	const tile = (band: { kind: string; items: unknown[] }) => (!large ? 120 : band.kind === 'tiles' && band.items.length === 3 ? 88 : 150);
	const most = (items: { v: number }[]) => Math.max(...items.map((item) => item.v), 1);
</script>

{#each shown as band, i (i)}
	<section class="band" style={paint(colours[roles[i]])} data-band={band.kind}>
		{#if band.kind === 'number'}
			<div class="row">
				<div class="grow">
					<div class="ip-t half" style:--fs={words(band.title, large ? 21 : 13.5, beside(band.emoji))}>{band.title}</div>
					<div class="ip-big loud" style:--fs={fit(band.value, large ? 58 : 27, band.emoji ? width - (large ? 100 : 44) : width, 2, large ? 26 : 16)}>{band.value}</div>
					{#if band.text}<div class="ip-t" style:--fs={words(band.text, large ? 18 : 13, beside(band.emoji))}>{band.text}</div>{/if}
				</div>
				{#if band.emoji}<span class="emoji" style:--fs={large ? 78 : 34}>{band.emoji}</span>{/if}
			</div>
		{:else if band.kind === 'note'}
			<div class="row">
				<div class="grow">
					<div class="title flat" style:--fs={words(band.title, large ? 27 : 15.5, beside(band.emoji))}>{band.title}</div>
					{#if band.text && large}<div class="ip-t above" style:--fs={words(band.text, 18, beside(band.emoji))}>{band.text}</div>{/if}
				</div>
				{#if band.emoji}<span class="emoji" style:--fs={large ? 70 : 30}>{band.emoji}</span>{/if}
			</div>
		{:else if band.kind === 'bars'}
			<div class="title" style:--fs={words(band.title, large ? 27 : 15.5, width)}>{band.title}</div>
			<div class="lines">
				{#each band.items.slice(0, large ? 6 : 4) as item, n (n)}
					{#if large}
						<div class="ip-bar ip-t" class:bold={item.best} style:--fs="17">
							<span class="ip-t" style:--fs={words(item.name, 17, 100)}>{item.name}</span>
							<span class="row"><i class:best={item.best} style:width="{Math.max(6, (item.v / most(band.items)) * 62)}%"></i>{item.text}</span>
						</div>
					{:else}<div class="pairs ip-t" class:bold={item.best} style:--fs={words(item.name, 14, next(item.text, 14))}><span>{item.name}</span><b>{item.text}</b></div>{/if}
				{/each}
			</div>
		{:else if band.kind === 'tiles' || band.kind === 'pair'}
			{#if band.title}<div class="title" style:--fs={words(band.title, large ? 27 : 15.5, width)}>{band.title}</div>{/if}
			<div class="tiles" class:three={band.kind === 'tiles' && band.items.length === 3}>
				{#each band.items.slice(0, 6) as item, n (n)}
					<div class="tile centre">
						{#if item.emoji}<div class="emoji" style:--fs={large ? 54 : 28}>{item.emoji}</div>{/if}
						{#if 'title' in item}
							<div class="ip-t half" style:--fs={words(item.title, large ? 20 : 14.5, tile(band))}>{item.title}</div>
							{#if item.text}<div class="ip-t" style:--fs={words(item.text, large ? 15.5 : 13, tile(band))}>{item.text}</div>{/if}
							{#if item.value}<div class="ip-t bold loud" style:--fs={words(item.value, large ? 19 : 14.5, tile(band))}>{item.value}</div>{/if}
						{:else}
							{#if item.value}<div class="ip-big" style:--fs={fit(item.value, large ? 32 : 20, tile(band), 1, 14)}>{item.value}</div>{/if}
							<div class="ip-t half" style:--fs={words(item.text, large ? 16 : 13, tile(band))}>{item.text}</div>
						{/if}
					</div>
				{/each}
			</div>
		{:else if band.kind === 'list'}
			<div class="title" style:--fs={words(band.title, large ? 27 : 15.5, width)}>{band.title}</div>
			<div class="lines">
				{#each band.items.slice(0, large ? 8 : 5) as item, n (n)}
					<div class="pairs">
						<div>
							<div class="ip-t half" style:--fs={words(item.title, large ? 18 : 14, next(item.value, large ? 18 : 14))}>{#if item.label}<span class="loud">{item.label}</span>{' '}{/if}{item.title}</div>
							{#if item.text && large}<div class="ip-t" style:--fs={words(item.text, 15.5, next(item.value, 18))}>{item.text}</div>{/if}
						</div>
						{#if item.value}<b class="ip-t loud" style:--fs={large ? 18 : 14}>{item.value}</b>{/if}
					</div>
				{/each}
			</div>
		{:else}
			{#if band.title}<div class="title" style:--fs={words(band.title, large ? 27 : 15.5, width)}>{band.title}</div>{/if}
			<div class="ip-t" style:--fs={words(band.text, large ? 18 : 14, width)}>{band.text}</div>
		{/if}
	</section>
{/each}

<style>
	.row {
		display: flex;
		align-items: center;
		gap: calc(var(--u) * 10);
	}
	.grow {
		flex: 1;
		min-width: 0;
	}
	.flat {
		margin: 0;
	}
	.above {
		margin-top: calc(var(--u) * 8);
	}
	.centre {
		text-align: center;
	}
	.three {
		grid-template-columns: 1fr 1fr 1fr;
	}
	:global(.watchLarge) .three {
		grid-template-columns: 1fr;
	}
	.lines {
		display: grid;
		gap: calc(var(--u) * 10);
	}
	:global(.watchLarge) .lines {
		gap: calc(var(--u) * 5);
	}
	.ip-bar {
		display: grid;
		grid-template-columns: calc(var(--u) * 104) 1fr;
		align-items: center;
		gap: calc(var(--u) * 10);
	}
	.ip-bar span {
		min-width: 0;
	}
	.ip-bar i {
		flex: none;
		height: calc(var(--u) * 32);
		border-radius: calc(var(--u) * 12);
		background: var(--second);
	}
	.ip-bar i.best {
		height: calc(var(--u) * 40);
		background: var(--strong);
	}
	.pairs {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: calc(var(--u) * 12);
	}
	.pairs b {
		flex: none;
	}
</style>
