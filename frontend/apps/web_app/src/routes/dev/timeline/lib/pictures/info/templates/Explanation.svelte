<!-- Explanation: the subject in large letters with the answer below it; in the large picture also its two or three parts beside each other. -->
<script lang="ts">
	import { paint, type Colours } from '../colours';
	import { readable } from '../fitBox';
	import { words } from '../fitText';
	import MoreBands from '../MoreBands.svelte';
	import Statement from '../Statement.svelte';
	import type { InfoSize } from '../types';
	import type { ExplanationInfo } from './explanation';

	let { data, size, colours }: { data: ExplanationInfo; size: InfoSize; colours: Colours } = $props();
	const large = $derived(size === 'large');
	const parts = $derived(data.parts.slice(0, 3));
	const GAP = 16;
	const column = $derived((378 - GAP * (parts.length - 1)) / parts.length);
	/** Beside each other only while the longest word stays easy to read, else below each other. */
	const row = $derived(large && parts.every((part) => words(part.title, 19, column) >= 15 && words(part.text, 16, column) >= 13.5));
	/** Room for the words of one part, in units of the drawing. */
	const width = $derived(row ? column : large ? 290 : 112);
</script>

<Statement say={data.title} text={data.short} emoji={data.emoji} {size} {colours} />
{#if large || size === 'watchLarge'}
	<div class="rest">
		<section class="band" style={paint(colours.contrast)}>
			<div class="parts" class:row class:large>
				{#each parts as part, i (i)}
					{@const title = readable(part.title, large ? 19 : 14.5, width, large ? 15 : 12.5)}
					{@const text = readable(part.text, 16, width, 13.5)}
					<div class="part">
						{#if part.emoji}<span class="emoji" style:--fs={row ? 58 : large ? 46 : 26}>{part.emoji}</span>{/if}
						<div class="about">
							<div class="ip-t bold" style:--fs={title.size}>{title.text}</div>
							{#if large}<div class="ip-t" style:--fs={text.size}>{text.text}</div>{/if}
						</div>
					</div>
				{/each}
			</div>
		</section>
		<MoreBands bands={data.more} {size} {colours} from={0} />
	</div>
{/if}

<style>
	.parts {
		display: grid;
		gap: calc(var(--u) * 8);
	}
	.parts.large {
		gap: calc(var(--u) * 16);
	}
	.parts.row {
		grid-auto-flow: column;
		grid-auto-columns: minmax(0, 1fr);
	}
	.part {
		display: flex;
		align-items: center;
		gap: calc(var(--u) * 8);
		min-width: 0;
	}
	.row .part {
		display: grid;
		align-content: start;
		justify-items: center;
		gap: calc(var(--u) * 10);
		text-align: center;
	}
	.about {
		display: grid;
		gap: calc(var(--u) * 4);
		min-width: 0;
	}
</style>
