<!--
  InfoPicture: the picture of an answer, in four sizes from one data object. The watch card and the
  card are still pictures that fill their place; the large ones are as tall as their content and
  scroll with the page around them. On a wide screen the large one unfolds into two columns, and takes
  smaller steps on a low one: its first part fits into the height the screen names in `--ip-room`.
  All lengths count in units of the drawing (card 400 wide, large 430, watch 182), so a picture
  looks the same at every width without measuring anything.
  The top right corner of card and large picture stays free for the buttons of the screen around it.
-->
<script lang="ts" module>
	type Drawing = Component<{ data: InfoPicture; size: InfoSize; colours: Colours; onOpen?: (id: string) => void }>;
	/** `./templates/Flight.svelte` draws the template "flight". */
	const files = import.meta.glob<{ default: Drawing }>('./templates/*.svelte', { eager: true });
	const drawings = new Map(Object.entries(files).map(([path, file]) => [path.slice(path.lastIndexOf('/') + 1, -'.svelte'.length).toLowerCase(), file.default]));
</script>

<script lang="ts">
	import type { Component } from 'svelte';
	import { colourStyle } from './colourStyle.svelte';
	import { coloursFor, type Colours, type ColourStyle } from './colours';
	import { familyOf, familyRoleOf, variedRole } from './families';
	import { templateOf } from './registry';
	import type { InfoPicture, InfoSize } from './types';

	let {
		picture,
		size,
		style = colourStyle.style,
		hue = colourStyle.hue,
		family,
		onOpen
	}: {
		picture: InfoPicture;
		size: InfoSize;
		style?: ColourStyle;
		hue?: number;
		/** The stored colour family of the chat's project. Without one the picture has mixed colours. */
		family?: string;
		/** Opens an entry of the large picture, by its id. Without it nothing in the picture looks operable. */
		onOpen?: (id: string) => void;
	} = $props();

	const theme = $derived(templateOf(picture.template)?.theme);
	const project = $derived.by(() => {
		const name = familyOf(family);
		return name && { family: name, ground: familyRoleOf(picture.ground) ?? variedRole(picture.shows?.[0]?.id ?? JSON.stringify(picture)) };
	});
	const Drawn = $derived(drawings.get(picture.template));
	const open = $derived(size === 'large' ? onOpen : undefined);
</script>

<div class="ip {size}" lang={picture.lang} data-testid="tl-info" data-template={picture.template} data-size={size} data-style={style} data-family={project?.family} data-ground={project?.ground}>
	<div class="sheet">
		{#if theme && Drawn}<Drawn data={picture} {size} colours={coloursFor(theme, style, hue, project)} onOpen={open} />{/if}
	</div>
</div>

<style>
	.ip {
		container-type: inline-size;
		width: 100%;
		overflow: hidden;
		border-radius: inherit;
		font-family: var(--tl-font, var(--font-primary, 'Lexend Deca Variable', 'Lexend Deca', system-ui, sans-serif));
		text-align: start;
	}
	.card,
	.watch {
		position: absolute;
		inset: 0;
		container-type: size;
	}
	.sheet {
		--u: calc(100cqw / 430);
		position: relative;
		font-size: calc(var(--u) * 18);
		font-weight: 400;
		line-height: 1.35;
		/* Words are never broken: a word that is too long gets smaller letters (fitText.ts). */
		overflow-wrap: normal;
		word-break: normal;
		hyphens: manual;
	}
	.card .sheet {
		--u: min(calc(100cqw / 400), calc(100cqh / 250));
		height: 100%;
	}
	.watch .sheet {
		--u: min(calc(100cqw / 182), calc(100cqh / 98));
		height: 100%;
	}
	.watchLarge .sheet {
		--u: calc(100cqw / 182);
	}

	/* Widths count with their padding, whatever page the picture stands on. */
	.sheet,
	.sheet :global(*) {
		box-sizing: border-box;
	}

	/* A coloured part. `hero` is the whole card, or the first part of a large picture. */
	.ip :global(.band),
	.ip :global(.ip-hero) {
		position: relative;
		overflow: hidden;
		background: var(--bg);
		color: var(--ink);
	}
	.card :global(.ip-hero),
	.watch :global(.ip-hero) {
		height: 100%;
	}
	.large :global(.band) {
		padding: calc(var(--u) * 26) calc(var(--u) * 26) calc(var(--u) * 28);
	}
	/* A button of the screen that lies in the lower corner covers no words once the picture is at its end. */
	.large :global(.rest > .band:last-child) {
		padding-bottom: max(calc(var(--u) * 28), var(--ip-corner, 0px));
	}
	.watchLarge :global(.band) {
		padding: calc(var(--u) * 14) calc(var(--u) * 15);
	}
	/* The buttons stand above the picture, not on it; on the watch there is room for the clock. */
	.large :global(.band.first) {
		padding-top: calc(var(--u) * 34);
	}
	.watchLarge :global(.band.first) {
		padding-top: calc(var(--u) * 34);
	}
	.watchLarge :global(.rest > .band:last-child) {
		padding-bottom: calc(var(--u) * 26);
	}

	/* Sizes are set per text: --fs in units of the drawing. */
	.ip :global(.ip-t) {
		font-size: calc(var(--u) * var(--fs, 18));
		line-height: 1.25;
	}
	.ip :global(.ip-big) {
		font-size: calc(var(--u) * var(--fs, 60));
		font-weight: 700;
		letter-spacing: -0.035em;
		line-height: 1.02;
	}
	.ip :global(.half) {
		font-weight: 600;
	}
	.ip :global(.bold) {
		font-weight: 700;
	}
	.ip :global(.loud) {
		color: var(--strong);
	}
	.ip :global(.title) {
		font-size: calc(var(--u) * var(--fs, 27));
		font-weight: 700;
		line-height: 1.15;
		margin-bottom: calc(var(--u) * 16);
	}
	.watchLarge :global(.title) {
		margin-bottom: calc(var(--u) * 8);
	}
	.ip :global(.emoji) {
		/* Else a device may take a symbol from a font that has only its outline: a full moon was an empty circle. */
		font-family: 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', var(--font-primary), sans-serif;
		font-size: calc(var(--u) * var(--fs, 60));
		line-height: 1.1;
		letter-spacing: 0;
	}
	.ip :global(.clip) {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: var(--lines, 2);
		line-clamp: var(--lines, 2);
		overflow: hidden;
	}
	.ip :global(.tiles) {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: calc(var(--u) * 12);
	}
	.ip :global(.tile) {
		min-width: 0;
		padding: calc(var(--u) * 18) calc(var(--u) * 14);
		border-radius: calc(var(--u) * 24);
		background: var(--field);
		color: var(--ink);
	}
	.watchLarge :global(.tiles) {
		grid-template-columns: 1fr;
		gap: calc(var(--u) * 7);
	}
	.watchLarge :global(.tile) {
		padding: calc(var(--u) * 9) calc(var(--u) * 12);
		border-radius: calc(var(--u) * 16);
	}
	.ip :global(.side) {
		position: absolute;
		inset-block: 0;
		display: grid;
		place-items: center;
		background: var(--bg);
		color: var(--ink);
	}

	/* Around a part that stays in view nothing may be a scrolling box. The picture cannot ask for its own width, so this holds for every width. */
	.large:has(:global(.stays)),
	.large :global(.band.stays) {
		overflow: clip;
	}

	@container (min-width: 700px) {
		.large .sheet {
			--u: clamp(0.8px, min(calc(100cqw / 860), calc(var(--ip-room, 100000px) / 620)), 1.3px);
			display: grid;
			grid-template-columns: 1fr 1fr;
			align-items: stretch;
		}
		.large :global(.first) {
			min-height: calc(var(--u) * 560);
			display: grid;
			align-content: center;
		}
		/* Beside long parts this one is much taller than the screen: its words stand at the top, where they are seen. */
		.large :global(.band.first:not(.sole, :only-child)) {
			align-content: start;
			padding-top: calc(var(--u) * 48);
		}
		/* The dish and its name stay in view while the other half scrolls. */
		.large :global(.band.first.stays) {
			display: block;
		}
		.large :global(.stays > div) {
			position: sticky;
			/* Clear of the edge, where the picture fades while it is scrolled. */
			top: max(calc(var(--u) * 48), 60px);
		}
		/* Both columns end together: the last part takes the room that is left. */
		.large :global(.rest) {
			display: flex;
			flex-direction: column;
		}
		.large :global(.rest > .band:last-child) {
			flex: 1;
		}
	}
</style>
