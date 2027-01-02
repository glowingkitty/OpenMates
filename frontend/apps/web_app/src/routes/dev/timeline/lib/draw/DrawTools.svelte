<!--
  DrawTools: pen icon, three colours and undo, centred above the microphone next to the
  chat button (prototype `.pens`, pictures "vis", "draw"). Shown by the card screen only on
  visual results (VISUAL_KINDS). There is no send button: the marked screenshot goes with
  the next words or message. Entry component: no props, reads nav and the ink state.
-->
<script lang="ts">
	import Glyph from '../core/Glyph.svelte';
	import { nav } from '../core/nav.svelte';
	import { PEN_COLOURS, ink, pickColour, undo } from './ink.svelte';
</script>

<div class="pens" role="group" aria-label="Draw on it" data-testid="tl-pens">
	<Glyph name="sk" size={22} />
	{#each PEN_COLOURS as c (c.id)}
		<button
			class="col"
			class:on={nav.pen === c.value}
			style:--c={c.value}
			aria-label={c.label}
			aria-pressed={nav.pen === c.value}
			onclick={() => pickColour(c.value)}
			data-testid="tl-pen-{c.id}"
		></button>
	{/each}
	<button
		class="und"
		aria-label="Undo"
		disabled={ink.strokes.length === 0}
		onclick={undo}
		data-testid="tl-pen-undo"><Glyph name="un" size={21} width={2.2} /></button
	>
</div>

<style>
	.pens {
		display: flex;
		align-items: center;
		gap: 1px;
		height: 52px;
		padding: 0 4px 0 13px;
		border-radius: 26px;
		background: var(--btn);
		color: var(--bi);
	}
	.pens > :global(svg) {
		margin-right: 5px;
		flex: none;
	}
	.col {
		width: 42px;
		height: 44px;
		border-radius: 50%;
		display: grid;
		place-items: center;
		flex: none;
	}
	.col::before {
		content: '';
		width: 24px;
		height: 24px;
		border-radius: 50%;
		background: var(--c);
	}
	.col.on::before {
		box-shadow:
			0 0 0 3px var(--btn),
			0 0 0 6px var(--bi);
	}
	.und {
		width: 42px;
		height: 44px;
		display: grid;
		place-items: center;
		color: var(--bi);
	}
	.und:disabled {
		opacity: 0.3;
	}
</style>
