<!--
  InkLayer: the strokes over an opened visual result (prototype `.ink` svg). While a pen
  colour is picked it takes the pointer, so the result below is frozen; otherwise it lets
  every touch through and the result stays usable.
-->
<script lang="ts">
	import { nav } from '../core/nav.svelte';
	import { BOX, bindInk, ink, pathOf, strokesFor, type Stroke } from './ink.svelte';

	let { cardId }: { cardId: string } = $props();

	let svg: SVGSVGElement;
	let current: Stroke | null = null;
	let rect: DOMRect | null = null;

	$effect.pre(() => bindInk(cardId));
	const strokes = $derived(strokesFor(cardId));

	function point(e: PointerEvent): [number, number] {
		const r = rect ?? svg.getBoundingClientRect();
		return [((e.clientX - r.left) / r.width) * BOX.w, ((e.clientY - r.top) / r.height) * BOX.h];
	}

	function down(e: PointerEvent): void {
		if (!nav.pen) return;
		e.preventDefault();
		svg.setPointerCapture(e.pointerId);
		rect = svg.getBoundingClientRect();
		current = { color: nav.pen, points: [point(e)] };
		ink.strokes.push(current);
		current = ink.strokes[ink.strokes.length - 1];
	}

	function move(e: PointerEvent): void {
		if (!current) return;
		current.points.push(point(e));
	}

	function up(): void {
		current = null;
		rect = null;
	}
</script>

<svg
	bind:this={svg}
	class="ink"
	class:on={!!nav.pen}
	class:away={ink.handedOff}
	viewBox="0 0 {BOX.w} {BOX.h}"
	preserveAspectRatio="none"
	data-testid="tl-ink"
	role="img"
	aria-label="Your drawing"
	onpointerdown={down}
	onpointermove={move}
	onpointerup={up}
	onpointercancel={up}
>
	{#each strokes as s, i (i)}
		<path d={pathOf(s)} stroke={s.color} />
	{/each}
</svg>

<style>
	.ink {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
		overflow: visible;
		z-index: 3;
	}
	.ink.on {
		pointer-events: auto;
		touch-action: none;
		cursor: crosshair;
	}
	.ink.away {
		opacity: 0;
	}
	path {
		fill: none;
		stroke-linecap: round;
		stroke-linejoin: round;
		vector-effect: non-scaling-stroke;
		stroke-width: 5px;
	}
</style>
