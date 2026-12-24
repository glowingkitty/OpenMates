<!--
  Glyph: one line icon of the timeline interface (prototype helper `sv(G.x, size, width)`).
  Stroke uses currentColor. Decorative by default; pass `label` for a standalone meaning.
-->
<script lang="ts">
	import { GLYPHS } from './glyphs';

	let {
		name,
		size = 24,
		width = 2,
		label
	}: { name: string; size?: number; width?: number; label?: string } = $props();
</script>

<svg
	aria-hidden={label ? undefined : 'true'}
	aria-label={label}
	role={label ? 'img' : undefined}
	width={size}
	height={size}
	viewBox="0 0 24 24"
	fill="none"
	stroke="currentColor"
	stroke-width={width}
	stroke-linecap="round"
	stroke-linejoin="round"
>
	<!-- eslint-disable-next-line svelte/no-at-html-tags -- static path data from glyphs.ts, never user content -->
	{@html GLYPHS[name] ?? ''}
</svg>
