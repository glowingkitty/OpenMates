<!-- Place: one place and what is known about it. A check mark stands only for what was confirmed. -->
<script lang="ts">
	import { paint, type Colours } from '../colours';
	import { fit, linesOf, settled, shorten, words } from '../fitText';
	import MoreBands from '../MoreBands.svelte';
	import type { InfoSize } from '../types';
	import type { PlaceInfo } from './place';

	let { data, size, colours }: { data: PlaceInfo; size: InfoSize; colours: Colours } = $props();

	const large = $derived(size === 'large');
	/** On the small watch card two facts of one line each, or the first one on two lines. */
	const short = $derived((data.facts ?? []).slice(0, 2).every((fact) => linesOf(fact.text, 13, fact.checked === undefined ? 118 : 90) === 1));
	const facts = $derived((data.facts ?? []).slice(0, size === 'watch' ? (short ? 2 : 1) : size === 'card' ? 4 : 6));
	const others = $derived((data.others ?? []).slice(0, 4));
	const OTHER = ['b', 'c'] as const;
</script>

{#snippet sign(at: number)}
	{#if data.emoji}<span class="emoji" style:--fs={at}>{data.emoji}</span>
	{:else}
		<svg viewBox="0 0 48 60" style="height:calc(var(--u)*{at});color:var(--strong)" aria-hidden="true">
			<path fill="currentColor" fill-rule="evenodd" d="M24 0a23 23 0 0 0-23 23c0 16 23 37 23 37s23-21 23-37A23 23 0 0 0 24 0m0 14a9 9 0 1 1 0 18 9 9 0 0 1 0-18" />
		</svg>
	{/if}
{/snippet}

{#snippet mark(checked: boolean | undefined, at: number)}
	{#if checked !== undefined}
		<span class="mark" style="{checked ? paint(colours.b) : ''}--at:{at}" class:yes={checked} data-checked={checked}>{checked ? '✓' : '?'}</span>
	{/if}
{/snippet}

{#if size === 'card'}
	<section class="ip-hero" style={paint(colours.main)}>
		<div class="side" style="{paint(colours.contrast)}left:0;width:calc(var(--u)*140)">{@render sign(86)}</div>
		<div class="card-words">
			<div class="ip-big name clip corner" style:--lines="3" style:--fs={fit(data.name, 28, 182, 2, 19)}>{shorten(data.name, fit(data.name, 28, 182, 2, 19), 182, 3)}</div>
			{#if facts.length}
				<div class="facts">
					{#each facts as fact, i (i)}
						<div class="fact">{@render mark(fact.checked, 26)}<span class="ip-t half clip" style:--lines={facts.length > 3 ? 1 : 2} style:--fs={words(fact.text, 16, fact.checked === undefined ? 220 : 186)}>{shorten(fact.text, words(fact.text, 16, fact.checked === undefined ? 220 : 186), fact.checked === undefined ? 220 : 186, facts.length > 3 ? 1 : 2)}</span></div>
					{/each}
				</div>
			{:else if data.address}<div class="ip-t half clip" style:--lines="3" style:--fs={words(data.address, 16, 220)}>{shorten(data.address, words(data.address, 16, 220), 220, 3)}</div>{/if}
		</div>
	</section>
{:else if size === 'watch'}
	{@const name = settled(data.name, 118, [16, 2, 13], [14, 3, 11])}
	<section class="ip-hero" style={paint(colours.main)}>
		<div class="side" style="{paint(colours.contrast)}left:0;width:calc(var(--u)*46)">{@render sign(32)}</div>
		<div class="watch-words">
			<div class="ip-big name clip" style:--lines={name.lines} style:--fs={name.size}>{name.text}</div>
			{#each facts as fact, i (i)}
				<div class="fact">{@render mark(fact.checked, 18)}<span class="ip-t half clip" style:--lines={short ? 1 : 2} style:--fs={words(fact.text, 13, fact.checked === undefined ? 116 : 90)}>{shorten(fact.text, words(fact.text, 13, fact.checked === undefined ? 116 : 90), fact.checked === undefined ? 116 : 90, short ? 1 : 2)}</span></div>
			{/each}
		</div>
	</section>
{:else}
	<section class="band first" style={paint(colours.contrast)}>
		<div>
			<div class="centre">{@render sign(large ? 140 : 56)}</div>
			<div class="ip-big name ip-top" style:--fs={fit(data.name, large ? 56 : 24, large ? 370 : 150, 3, large ? 30 : 17)}>{data.name}</div>
			{#if data.address && large}<div class="ip-t half loud ip-top" style:--fs={words(data.address, 20, 370)}>{data.address}</div>{/if}
		</div>
	</section>
	<div class="rest">
		{#if facts.length}
			<section class="band" style={paint(colours.main)}>
				{#if large}
					<div class="tiles">
						{#each facts as fact, i (i)}
							<div class="tile" style={fact.checked ? `${paint(colours.b)}background:var(--bg)` : ''}>
								{@render mark(fact.checked, 46)}
								<div class="ip-t half" class:ip-top={fact.checked !== undefined} style:--fs={fit(fact.text, 21, 150, 4, 15)}>{fact.text}</div>
								{#if fact.note}<div class="ip-t" style:--fs={words(fact.note, 15, 150)}>{fact.note}</div>{/if}
							</div>
						{/each}
					</div>
				{:else}
					<div class="facts">
						{#each facts as fact, i (i)}<div class="fact">{@render mark(fact.checked, 24)}<span class="ip-t half" style:--fs={words(fact.text, 15, fact.checked === undefined ? 150 : 114)}>{fact.text}</span></div>{/each}
					</div>
				{/if}
			</section>
		{/if}
		<MoreBands bands={data.more} {size} {colours} from={0} />
		{#if others.length}
			<section class="band" style={paint(colours.a)}>
				{#if data.othersTitle}<div class="title" style:--fs={words(data.othersTitle, large ? 27 : 15.5, large ? 370 : 150)}>{data.othersTitle}</div>{/if}
				<div class="others">
					{#each others as other, i (i)}
						<div class="tile other" style="{paint(colours[OTHER[i % 2]])}background:var(--bg)">
							<div>
								<div class="ip-t bold" style:--fs={words(other.name, large ? 21 : 15, other.value ? (large ? 210 : 62) : large ? 340 : 120)}>{other.name}</div>
								{#if other.address && large}<div class="ip-t" style:--fs={words(other.address, 15.5, other.value ? 210 : 340)}>{other.address}</div>{/if}
							</div>
							{#if other.value}
								<div class="value">
									{#if other.label}<div class="ip-t half" style:--fs={words(other.label, large ? 14 : 12, large ? 120 : 60)}>{other.label}</div>{/if}
									<div class="ip-big" style:--fs={fit(other.value, large ? 34 : 18, large ? 120 : 60)}>{other.value}</div>
								</div>
							{/if}
						</div>
					{/each}
				</div>
			</section>
		{/if}
	</div>
{/if}

<style>
	.name {
		letter-spacing: -0.02em;
		line-height: 1.07;
	}
	.card-words {
		position: absolute;
		inset: 0 calc(var(--u) * 14) 0 calc(var(--u) * 160);
		display: grid;
		align-content: center;
		gap: calc(var(--u) * 14);
	}
	/* The corner beside the first line is for the button around the picture. */
	.corner {
		padding-right: calc(var(--u) * 40);
	}
	.watch-words {
		position: absolute;
		inset: 0 calc(var(--u) * 6) 0 calc(var(--u) * 56);
		display: grid;
		align-content: center;
		gap: calc(var(--u) * 5);
	}
	.facts,
	.others {
		display: grid;
		gap: calc(var(--u) * 9);
	}
	.fact {
		display: flex;
		align-items: center;
		gap: calc(var(--u) * 9);
		min-width: 0;
	}
	.mark {
		flex: none;
		display: inline-grid;
		place-items: center;
		width: calc(var(--u) * var(--at));
		aspect-ratio: 1;
		border-radius: 50%;
		background: var(--field);
		color: var(--strong);
		font-size: calc(var(--u) * var(--at) * 0.58);
		font-weight: 700;
		line-height: 1;
	}
	.mark.yes {
		background: var(--strong);
		color: var(--on);
	}
	.centre {
		text-align: center;
	}
	.ip-top {
		margin-top: calc(var(--u) * 10);
	}
	.other {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: calc(var(--u) * 12);
	}
	.value {
		flex: none;
		text-align: end;
	}
</style>
