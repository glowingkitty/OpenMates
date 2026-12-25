<!-- Fact: what was asked, small, and the answer as large as it can be. -->
<script lang="ts">
	import { paint, type Colours } from '../colours';
	import { fit, words } from '../fitText';
	import MoreBands from '../MoreBands.svelte';
	import type { InfoSize } from '../types';
	import type { FactInfo } from './fact';

	let { data, size, colours }: { data: FactInfo; size: InfoSize; colours: Colours } = $props();

	const large = $derived(size === 'large');
	/** On the card the symbol has a side of its own, so the words have the rest. */
	const room = $derived(data.emoji ? 214 : 352);
	const letters = $derived({
		card: fit(data.answer, data.emoji ? 62 : 84, room, 2, 30),
		watch: fit(data.answer, 32, data.emoji ? 108 : 156, 2, 17),
		large: fit(data.answer, 92, 370, 2, 40),
		watchLarge: fit(data.answer, 34, 150, 2, 18)
	}[size]);
	/** The line above stays smaller than the answer, also when one very long word makes the answer small. */
	const above = (own: number): number => Math.min(own, letters * 0.85);
</script>

{#if size === 'card'}
	<section class="ip-hero" style={paint(colours.main)}>
		{#if data.emoji}<div class="side ip-end" style="{paint(colours.contrast)}right:0;width:calc(var(--u)*140)"><span class="emoji" style:--fs="88">{data.emoji}</span></div>{/if}
		<div class="card-words" style:--room={room}>
			{#if data.about}<div class="ip-t half clip" class:corner={!data.emoji} style:--fs={above(fit(data.about, 18, data.emoji ? room : 290, 2, 14))}>{data.about}</div>{/if}
			<div class="ip-big loud" style:--fs={letters}>{data.answer}</div>
			{#if data.text}<div class="ip-t clip" style:--lines="3" style:--fs={fit(data.text, 17, room, 3, 14)}>{data.text}</div>{/if}
		</div>
	</section>
{:else if size === 'watch'}
	<section class="ip-hero" style={paint(colours.main)}>
		<div class="watch-words">
			{#if data.about}<div class="ip-t half clip" style:--fs={above(fit(data.about, 13, data.emoji ? 112 : 156, 2, 11.5))}>{data.about}</div>{/if}
			<div class="row">
				<div class="ip-big loud grow" style:--fs={letters}>{data.answer}</div>
				{#if data.emoji}<span class="emoji" style:--fs="36">{data.emoji}</span>{/if}
			</div>
		</div>
	</section>
{:else}
	<section class="band first" style={paint(colours.main)}>
		<div>
			{#if data.emoji}<div class="emoji" style:--fs={large ? 150 : 60}>{data.emoji}</div>{/if}
			{#if data.about}<div class="ip-t half above" style:--fs={above(words(data.about, large ? 24 : 14.5, large ? 370 : 150))}>{data.about}</div>{/if}
			<div class="ip-big loud" style:--fs={letters}>{data.answer}</div>
			{#if data.text}<div class="ip-t half ip-under" style:--fs={words(data.text, large ? 22 : 14, large ? 370 : 150)}>{data.text}</div>{/if}
		</div>
	</section>
	{#if data.more?.length}<div class="rest"><MoreBands bands={data.more} {size} {colours} from={2} before={colours.main.bg} /></div>{/if}
{/if}

<style>
	.card-words {
		position: absolute;
		inset-block: 0;
		left: calc(var(--u) * 24);
		width: calc(var(--u) * var(--room));
		display: grid;
		align-content: center;
		gap: calc(var(--u) * 10);
	}
	/* The corner beside the first line is for the button around the picture. */
	.corner {
		padding-right: calc(var(--u) * 56);
	}
	.watch-words {
		height: 100%;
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
	.above {
		margin-block: calc(var(--u) * 12) calc(var(--u) * 4);
	}
	.ip-under {
		margin-top: calc(var(--u) * 14);
	}
	:global(.watchLarge) .ip-under {
		margin-top: calc(var(--u) * 6);
	}
	/* Nothing further below or beside: on a wide screen it takes both columns. */
	.first:only-child {
		grid-column: 1 / -1;
	}
</style>
