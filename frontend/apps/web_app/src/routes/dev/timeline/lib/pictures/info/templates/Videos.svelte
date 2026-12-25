<!-- Videos: the one to watch first with its length set large, then the others as tiles. -->
<script lang="ts">
	import { paint, type Colours } from '../colours';
	import { fit, linesOf, settled, shorten, words } from '../fitText';
	import MoreBands from '../MoreBands.svelte';
	import type { InfoSize } from '../types';
	import type { VideosInfo } from './videos';

	let { data, size, colours, onOpen }: { data: VideosInfo; size: InfoSize; colours: Colours; onOpen?: (id: string) => void } = $props();

	const first = $derived(data.first);
	const others = $derived((data.others ?? []).slice(0, size === 'large' ? 4 : 3));
</script>

{#snippet play(id: string | undefined, name: string)}
	{#if id && onOpen}
		<button class="play" aria-label={name} onclick={() => onOpen(id)} data-testid="tl-info-open">
			<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round" /></svg>
		</button>
	{/if}
{/snippet}

{#if size === 'card'}
	<section class="ip-hero" style={paint(colours.main)}>
		<div class="side card-side" style={paint(colours.contrast)}>
			{#if first.length}
				<div class="len">
					<div class="ip-big" style:--fs={fit(first.length, 60, 122)}>{first.length}</div>
					{#if first.unit}<div class="ip-t half" style:--fs={fit(first.unit, 17, 118, 2, 12)}>{first.unit}</div>{/if}
					{#if first.note}<div class="ip-t half clip note" style:--lines="3" style:--fs={words(first.note, 15, 118)}>{shorten(first.note, words(first.note, 15, 118), 118, 3)}</div>{/if}
				</div>
			{:else}<span class="emoji" style:--fs="84">🎬</span>{/if}
		</div>
		<div class="card-words">
			{#if data.label}<div class="ip-t half loud clip" style:--lines="1" style:--fs={words(data.label, 16, 208)}>{shorten(data.label, words(data.label, 16, 208), 208, 1)}</div>{/if}
			<div class="ip-big clip" style:--lines="4" style:--fs={fit(first.title, 40, 208, 3, 21)}>{shorten(first.title, fit(first.title, 40, 208, 3, 21), 208, 4)}</div>
			{#if first.by}<div class="ip-t half clip" style:--fs={words(first.by, 15, 208)}>{shorten(first.by, words(first.by, 15, 208), 208, 2)}</div>{/if}
		</div>
	</section>
{:else if size === 'watch'}
	{@const title = settled(first.title, 102, [23, 3, 14], [13, 5, 11])}
	<section class="ip-hero" style={paint(colours.main)}>
		<div class="side watch-side" style={paint(colours.contrast)}>
			{#if first.length}<div class="ip-big" style:--fs={fit(first.length, 21, 52, 1, 11)}>{first.length}</div>
			{:else}<span class="emoji" style:--fs="32">🎬</span>{/if}
		</div>
		<div class="watch-words">
			{#if data.label && linesOf(data.label, 12.5, 96) === 1}<div class="ip-t half loud" style:--fs={words(data.label, 12.5, 100)}>{data.label}</div>{/if}
			<div class="ip-big clip" style:--lines={title.lines} style:--fs={title.size}>{title.text}</div>
		</div>
	</section>
{:else}
	{@const large = size === 'large'}
	<section class="band first" style={paint(colours.main)}>
		<div>
			{#if data.label}<div class="ip-t half loud" style:--fs={words(data.label, large ? 20 : 14, large ? 370 : 150)}>{data.label}</div>{/if}
			<div class="ip-big name" style:--fs={fit(first.title, large ? 72 : 31, large ? 370 : 150, 4, large ? 32 : 18)}>{first.title}</div>
			<div class="row">
				{@render play(first.id, first.title)}
				<div>
					{#if first.length}<span class="ip-big loud" style:--fs={words(first.length, large ? 50 : 26, large ? 260 : 146)}>{first.length}</span>{/if}
					{#if first.unit}<span class="ip-t half" style:--fs={words(first.unit, large ? 18 : 13, large ? 260 : 146)}>{first.unit}</span>{/if}
					{#if first.by}<div class="ip-t" style:--fs={words(first.by, large ? 18 : 14, large ? 260 : 146)}>{first.by}</div>{/if}
				</div>
			</div>
		</div>
	</section>
	<div class="rest">
		<MoreBands bands={data.more} {size} {colours} from={0} />
		{#if others.length}
			<section class="band" style={paint(colours.contrast)}>
				{#if data.othersTitle}<div class="title" style:--fs={words(data.othersTitle, large ? 27 : 15.5, large ? 370 : 150)}>{data.othersTitle}</div>{/if}
				<div class="tiles">
					{#each others as other, i (i)}
						<div class="tile other" style={i % 3 === 1 ? `${paint(colours.main)}background:var(--bg)` : ''}>
							{#if other.length}
								<div class="ip-top"><span class="ip-big" class:loud={i % 3 === 1} style:--fs={fit(other.length, large ? 48 : 24, large ? 100 : 120)}>{other.length}</span>{@render play(other.id, other.title)}</div>
								{#if other.unit}<div class="ip-t half" style:--fs={words(other.unit, large ? 15 : 13, large ? 150 : 120)}>{other.unit}</div>{/if}
							{/if}
							<div class="ip-t what" class:half={!other.by} style:--fs={words(other.title, large ? 16 : 13, large ? 150 : 120)}>{other.title}</div>
							{#if other.by && large}<div class="ip-t half" style:--fs={words(other.by, 14, 150)}>{other.by}</div>{/if}
							{#if !other.length}{@render play(other.id, other.title)}{/if}
						</div>
					{/each}
				</div>
			</section>
		{/if}
	</div>
{/if}

<style>
	.card-side {
		right: 0;
		width: calc(var(--u) * 150);
		padding-inline: calc(var(--u) * 14);
		text-align: center;
	}
	.note {
		margin-top: calc(var(--u) * 18);
	}
	.card-words {
		display: grid;
		align-content: center;
		gap: calc(var(--u) * 10);
		width: calc(var(--u) * 250);
		height: 100%;
		padding-inline: calc(var(--u) * 24) calc(var(--u) * 14);
	}
	.watch-side {
		right: 0;
		width: calc(var(--u) * 62);
	}
	.watch-words {
		display: grid;
		align-content: center;
		gap: calc(var(--u) * 3);
		width: calc(var(--u) * 120);
		height: 100%;
		padding-inline: calc(var(--u) * 13) calc(var(--u) * 5);
	}
	.name {
		margin-block: calc(var(--u) * 10) calc(var(--u) * 20);
	}
	.row,
	.ip-top {
		display: flex;
		align-items: center;
		gap: calc(var(--u) * 16);
	}
	.ip-top {
		justify-content: space-between;
	}
	.what {
		margin-top: calc(var(--u) * 10);
	}
	.play {
		flex: none;
		display: grid;
		place-items: center;
		width: max(44px, calc(var(--u) * 84));
		aspect-ratio: 1;
		/* The app gives every button a width, a height and a shadow of its own. */
		min-width: 0;
		height: auto;
		margin: 0;
		padding: 0;
		border: 0;
		box-shadow: none;
		filter: none;
		border-radius: 50%;
		background: var(--ink);
		color: var(--bg);
		cursor: pointer;
	}
	.other .play {
		width: 44px;
	}
	.play svg {
		width: 45%;
		margin-left: 6%;
	}
</style>
