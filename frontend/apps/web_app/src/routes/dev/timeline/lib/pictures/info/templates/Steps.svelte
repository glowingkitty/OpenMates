<!-- Steps: the title, then every step on its own colour with a large number. -->
<script lang="ts">
	import { paint, type Colours } from '../colours';
	import { fit, words } from '../fitText';
	import MoreBands from '../MoreBands.svelte';
	import type { InfoSize } from '../types';
	import { countOf, groundOf, type StepsInfo } from './steps';

	let { data, size, colours }: { data: StepsInfo; size: InfoSize; colours: Colours } = $props();

	const large = $derived(size === 'large');
	const count = $derived(countOf(data));
	const about = $derived([data.text, count].filter(Boolean).join(', '));
	/** The card has room for five steps. */
	const first = $derived(data.steps.slice(0, 5));
	/** With a symbol at the steps the head needs none of its own. */
	const symbol = $derived(data.steps.some((step) => step.emoji) ? undefined : data.emoji);
</script>

{#snippet side(width: number, fs: number)}
	<div class="side" style="{paint(colours.main, 'second')}left:0;width:calc(var(--u)*{width})">
		{#if data.emoji}<span class="emoji" style:--fs={fs}>{data.emoji}</span>
		{:else}<span class="ip-big loud" style:--fs={fs}>{data.steps.length}</span>{/if}
	</div>
{/snippet}

{#if size === 'card'}
	<section class="ip-hero" style={paint(colours.main)}>
		{@render side(160, 104)}
		<div class="card-words">
			<div class="ip-big title-in clip corner" style:--fs={fit(data.title, 25, 168, 2, 15)}>{data.title}</div>
			{#if count ?? data.text}<div class="ip-t half loud clip" style:--lines="1" style:--fs={fit(count ?? data.text ?? '', 15.5, 206, 1, 13)}>{count ?? data.text}</div>{/if}
			<ol>
				{#each first as step, i (i)}
					<li><span class="no ip-t bold" style:--fs="12.5">{i + 1}</span><span class="ip-t half clip" style:--fs={fit(step.title, 15, 176, 1, 12)}>{step.title}</span></li>
				{/each}
			</ol>
		</div>
	</section>
{:else if size === 'watch'}
	<section class="ip-hero" style={paint(colours.main)}>
		{@render side(64, 42)}
		<div class="watch-words">
			<div class="ip-big title-in clip" style:--lines="3" style:--fs={fit(data.title, 16, 100, 3, 12)}>{data.title}</div>
			{#if count}<div class="ip-t half loud" style:--fs={fit(count, 13, 100, 1, 11)}>{count}</div>{/if}
		</div>
	</section>
{:else}
	<section class="band first" style={paint(colours.main, 'second')}>
		<div>
			{#if symbol}<div class="emoji" style:--fs={large ? 130 : 56}>{symbol}</div>{/if}
			<div class="ip-big" style:--fs={fit(data.title, large ? 58 : 24, large ? 370 : 150, 3, large ? 30 : 16)}>{data.title}</div>
			{#if about}<div class="ip-t half loud ip-under" style:--fs={words(about, large ? 21 : 14, large ? 370 : 150)}>{about}</div>{/if}
		</div>
	</section>
	<div class="rest">
		{#each data.steps as step, i (i)}
			<section class="band" style={groundOf(colours, i)}>
				<div class="step">
					<span class="no ip-big" style:--fs={large ? 31 : 14}>{i + 1}</span>
					<div class="grow">
						<div class="ip-t bold" style:--fs={words(step.title, large ? 25 : 15.5, large ? 292 : 116)}>{step.title}</div>
						{#if step.text && large}<div class="ip-t text" style:--fs={words(step.text, 18, 292)}>{step.text}</div>{/if}
					</div>
				</div>
				{#if step.emoji}<div class="emoji picture" style:--fs={large ? 104 : 42}>{step.emoji}</div>{/if}
			</section>
		{/each}
		<MoreBands bands={data.more} {size} {colours} from={0} before={/--bg:([^;]+)/.exec(groundOf(colours, data.steps.length - 1))?.[1]} />
	</div>
{/if}

<style>
	.title-in {
		letter-spacing: -0.02em;
		line-height: 1.1;
	}
	.card-words {
		position: absolute;
		inset: 0 calc(var(--u) * 14) 0 calc(var(--u) * 178);
		display: grid;
		align-content: center;
		gap: calc(var(--u) * 6);
	}
	/* The corner beside the first line is for the button around the picture. */
	.corner {
		padding-right: calc(var(--u) * 38);
	}
	ol {
		display: grid;
		gap: calc(var(--u) * 5);
		margin: calc(var(--u) * 2) 0 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: calc(var(--u) * 9);
		margin: 0;
	}
	li .clip {
		min-width: 0;
	}
	.no {
		flex: none;
		display: grid;
		place-items: center;
		width: calc(var(--u) * 22);
		aspect-ratio: 1;
		border-radius: 50%;
		background: var(--strong);
		color: var(--on);
		letter-spacing: 0;
	}
	:global(.large) .no {
		width: calc(var(--u) * 58);
	}
	:global(.watchLarge) .no {
		width: calc(var(--u) * 25);
	}
	.watch-words {
		position: absolute;
		inset: 0 calc(var(--u) * 7) 0 calc(var(--u) * 73);
		display: grid;
		align-content: center;
		gap: calc(var(--u) * 4);
	}
	.ip-under {
		margin-top: calc(var(--u) * 12);
	}
	:global(.watchLarge) .ip-under {
		margin-top: calc(var(--u) * 5);
	}
	.step {
		display: flex;
		align-items: center;
		gap: calc(var(--u) * 17);
	}
	:global(.watchLarge) .step {
		gap: calc(var(--u) * 9);
	}
	.grow {
		flex: 1;
		min-width: 0;
	}
	.text {
		margin-top: calc(var(--u) * 3);
	}
	.picture {
		margin-top: calc(var(--u) * 14);
		text-align: center;
	}
	:global(.watchLarge) .picture {
		margin-top: calc(var(--u) * 5);
	}
</style>
