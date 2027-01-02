<!--
  DocumentText: the text of a document on its sheet of paper (drawing l65). Cleaned and linked by the
  same functions as in the current app's view. What the answer refers to is marked in blue.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { sanitizeDocumentHtml } from '@openmates/ui/src/components/embeds/docs/docsEmbedContent';
	import { hydrateEmbedLinks, hydrateWikiLinks } from '@openmates/ui/src/utils/embedLinkUtils';
	import { text, type Content } from '../pictures/results/fields';
	import { markUsed } from './usedWords';

	let { content, used }: { content: Content; used: string } = $props();

	const html = $derived(sanitizeDocumentHtml(text(content, 'html')));
	let sheet = $state<HTMLElement>();

	// A page is drawn anew for every document, so its text never changes under these.
	onMount(() => {
		if (!sheet) return;
		markUsed(sheet, used)?.scrollIntoView({ block: 'center' });
		const links = [hydrateEmbedLinks(sheet), hydrateWikiLinks(sheet)];
		return () => links.forEach((end) => end?.());
	});
</script>

<article class="doc" bind:this={sheet} data-testid="tl-document">
	<!-- eslint-disable-next-line svelte/no-at-html-tags -- cleaned by sanitizeDocumentHtml: no scripts, handlers or styles are left -->
	{@html html}
</article>

<style>
	.doc {
		font-size: 16.5px;
		font-weight: 400;
		line-height: 1.5;
		overflow-wrap: anywhere;
	}
	.doc :global(:is(p, ul, ol, blockquote, pre, table, figure, dl)) {
		margin: 0 0 14px;
		font-size: inherit;
		line-height: inherit;
		color: inherit;
	}
	.doc :global(:is(h1, h2, h3, h4, h5, h6)) {
		margin: 22px 0 10px;
		font-weight: 600;
		line-height: 1.25;
		color: inherit;
	}
	.doc :global(:is(h1, h2)) {
		font-size: 21px;
	}
	.doc :global(:is(h3, h4, h5, h6)) {
		font-size: 18px;
	}
	.doc > :global(:first-child) {
		margin-top: 0;
	}
	.doc :global(:is(ul, ol)) {
		padding-left: 24px;
	}
	.doc :global(ul) {
		list-style: disc;
	}
	.doc :global(ol) {
		list-style: decimal;
	}
	.doc :global(li) {
		margin: 0 0 6px;
		color: inherit;
	}
	.doc :global(blockquote) {
		padding-left: 14px;
		border-left: 3px solid #d5d9e3;
	}
	/* A wide table moves by itself, the sheet stays. */
	.doc :global(table) {
		display: block;
		max-width: 100%;
		overflow-x: auto;
		border-collapse: collapse;
		overflow-wrap: normal;
	}
	.doc :global(:is(th, td)) {
		padding: 8px 12px;
		border: 1px solid #d5d9e3;
		text-align: left;
		vertical-align: top;
		color: inherit;
	}
	.doc :global(th) {
		font-weight: 600;
	}
	.doc :global(pre) {
		overflow-x: auto;
	}
	.doc :global(img) {
		max-width: 100%;
		height: auto;
	}
	/* Where a new page begins. */
	.doc :global(hr) {
		margin: 26px 0;
		border: 0;
		border-top: 1px dashed #c3c9d6;
	}
	.doc :global(a) {
		color: #3350b5;
	}
</style>
