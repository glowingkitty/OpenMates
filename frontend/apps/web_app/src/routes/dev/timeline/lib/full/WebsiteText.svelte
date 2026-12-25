<!--
  WebsiteText: what is stored of a found web page (drawing l01). The part the answer refers to is
  marked in blue; yellow is only ever the person's own mark.
-->
<script lang="ts">
	import type { Content } from '../pictures/results/fields';
	import { cutAt, paragraphsOf } from './websiteText';

	let { content, used }: { content: Content; used: string } = $props();

	const paragraphs = $derived(paragraphsOf(content));
</script>

{#each paragraphs as paragraph (paragraph)}
	<p class="rdt">{#each cutAt(paragraph, used) as piece, i (i)}{#if piece.used}<mark data-testid="tl-page-used">{piece.text}</mark>{:else}{piece.text}{/if}{/each}</p>
{/each}

<style>
	.rdt {
		font-size: 17px;
		font-weight: 400;
		line-height: 1.5;
		margin: 0 0 12px;
		color: var(--ink);
		overflow-wrap: anywhere;
	}
	mark {
		background: var(--used);
		color: var(--on-used);
		border-radius: 5px;
		padding: 1px 3px;
		box-decoration-break: clone;
		-webkit-box-decoration-break: clone;
	}
</style>
