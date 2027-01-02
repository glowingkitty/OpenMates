<!--
  Marked: a text with its finds marked where they stand. look="found" is the composer's yellow mark on the
  words; look="placeholder" shows what leaves the device in their place, in the dark amber monospace style.
-->
<script lang="ts">
	import type { Part } from './detect';
	import { S } from './strings';

	let { text, parts, look = 'found' }: { text: string; parts: Part[]; look?: 'found' | 'placeholder' } = $props();
</script>

<span class="marked" data-testid="try-marked">{#if parts.length === 0}{text}{:else}{#each parts as part, i (i)}{#if part.placeholder === undefined}{part.text}{:else if look === 'found'}<mark class="found" data-testid="try-mark" title={S.foundMark}>{part.text}</mark>{:else}<mark class="placeholder" data-testid="try-mark" title={S.placeholderMark}>{part.placeholder}</mark>{/if}{/each}{/if}</span>

<style>
	.marked {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	/* The global mark rule in fonts.css makes the words transparent. */
	mark {
		color: inherit;
		-webkit-text-fill-color: currentColor;
		border-radius: 4px;
	}
	.found {
		background: #ffe9a6;
		color: #2b2410;
	}
	.placeholder {
		background: #40280c;
		color: #ffd77a;
		font: 600 0.92em ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace;
		padding: 1px 4px;
	}
</style>
