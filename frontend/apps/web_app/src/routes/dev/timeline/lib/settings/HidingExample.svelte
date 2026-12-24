<!--
  HidingExample: one sentence as the person writes it, or as the AI reads it (drawing `.two3` and
  `.prp`). An example of how hiding works, never the person's own words. While hiding is off, the
  AI reads the same as the person writes.
-->
<script lang="ts">
	import { P } from './stringsPrivacy';

	/** `label` puts the kind in place of the words, `bar` only covers them. */
	let { as }: { as: 'words' | 'label' | 'bar' } = $props();
	const parts = P.example.split(/\[([^\]]+)\]/).map((text, i) => {
		const [words, label] = text.split('|');
		return { words, label: i % 2 ? label : undefined };
	});
</script>

{#each parts as { words, label }, i (i)}{#if label}<mark class={as}>{as === 'label' ? label : words}</mark>{:else}{words}{/if}{/each}

<style>
	/* The app's own `mark` paints only its background through see-through letters. */
	mark {
		-webkit-text-fill-color: currentColor;
		background-clip: border-box;
		padding: 1px 5px;
		border-radius: 5px;
		background: #ffe08a;
		color: #17191e;
	}
	.label {
		background: #17191e;
		color: white;
		font-size: 0.8em;
	}
	.bar {
		padding: 1px 3px;
		background: #17191e;
	}
</style>
