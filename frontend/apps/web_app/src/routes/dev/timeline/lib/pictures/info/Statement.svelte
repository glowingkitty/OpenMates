<!-- Statement: a few large words, up to two lines below them and a symbol beside or above. The card, and the first part of the large picture, of an explanation and of a number that stands alone. -->
<script lang="ts">
	import { paint, type Colours } from './colours';
	import { fitBox, readable, type Fitted } from './fitBox';
	import { linesOf } from './fitText';
	import type { InfoSize } from './types';

	let { say, title, text, emoji, size, colours, sole = false }: {
		/** The large words. */
		say: string;
		/** The line that belongs to them, right below: "for 1 cup of white rice". */
		title?: string;
		/** The last line. */
		text?: string;
		emoji?: string;
		size: InfoSize;
		colours: Colours;
		/** No other part follows. */
		sole?: boolean;
	} = $props();

	const large = $derived(size === 'large');
	const still = $derived(size === 'card' || size === 'watch');
	/** Units of the drawing: room for words, height of all words together, letters of the small lines; below `easy` a long word is divided. */
	const PLACE = $derived({
		card: { width: emoji ? 236 : 316, height: 214, small: 18, most: emoji ? 56 : 76, least: 15, easy: emoji ? 28 : 32 },
		watch: { width: emoji ? 98 : 158, height: 80, small: 13, most: emoji ? 22 : 32, least: 11, easy: emoji ? 13 : 16 },
		large: { width: 376, height: 330, small: 23, most: 88, least: 18, easy: 40 },
		watchLarge: { width: 150, height: 130, small: 14, most: 32, least: 13, easy: 16 }
	});
	const at = $derived(PLACE[size]);
	/** On the watch these lines have no room beside the symbol. */
	const under = $derived(size === 'watch' && emoji ? undefined : title);
	const below = $derived(size === 'watch' ? undefined : text);
	/** The line right below may take two lines on a card, the last one four. */
	const small = (line: string | undefined, lines: number): Fitted | undefined => (line ? readable(line, at.small, at.width, at.least, still ? lines : Infinity) : undefined);
	const first = $derived(small(under, 2));
	const last = $derived(small(below, 4));
	const tall = (line: Fitted | undefined, lines: number): number => (line ? Math.min(lines, linesOf(line.text.replaceAll('\u00ad', '-'), line.size, at.width)) * line.size * 1.25 + 6 : 0);
	const room = $derived(still ? at.height - tall(first, 2) - tall(last, 4) : at.height);
	const main = $derived(fitBox(say, at.most, at.width, room, at.easy));
	const lines = $derived(Math.max(1, Math.floor(room / (main.size * 1.02))));
</script>

<section class="{still ? 'ip-hero' : 'band'} first {size}" class:with={emoji} class:sole style={paint(colours.main)}>
	{#if emoji && still}
		<div class="side picture" style={paint(colours.contrast)}><span class="emoji" style:--fs={size === 'card' ? 92 : 40}>{emoji}</span></div>
	{/if}
	<div class="words">
		{#if emoji && !still}<div class="emoji" style:--fs={large ? 132 : 56}>{emoji}</div>{/if}
		<div class="ip-big loud" class:clip={still} style:--lines={lines} style:--fs={main.size}>{main.text}</div>
		{#if first}<div class="ip-t half" class:clip={still} style:--lines="2" style:--fs={first.size}>{first.text}</div>{/if}
		{#if last}<div class="ip-t" class:clip={still} style:--lines="4" style:--fs={last.size}>{last.text}</div>{/if}
	</div>
</section>

<style>
	.ip-hero {
		display: grid;
		align-content: center;
		padding: calc(var(--u) * 18) calc(var(--u) * 22);
	}
	.watch {
		padding: calc(var(--u) * 9) calc(var(--u) * 12);
	}
	.words {
		display: grid;
		gap: calc(var(--u) * 6);
		min-width: 0;
	}
	.large .words {
		gap: calc(var(--u) * 12);
	}
	.ip-hero.with .words {
		max-width: calc(var(--u) * 236);
	}
	.watch.with .words {
		max-width: calc(var(--u) * 98);
	}
	.picture {
		inset-inline-end: 0;
		width: calc(var(--u) * 126);
	}
	.watch .picture {
		width: calc(var(--u) * 60);
	}
	/* Room for the letters that reach below the line. */
	.ip-big.clip {
		padding-bottom: 0.14em;
		margin-bottom: -0.14em;
	}
	.sole {
		grid-column: 1 / -1;
	}
</style>
