<!--
  CodeText: the code of one file on a dark ground, and below it what its last run wrote (drawing l80).
  The run is the one the current app keeps for this file; a run that arrives meanwhile is shown too.
-->
<script lang="ts">
	import { highlightToLines } from '@openmates/ui/src/components/embeds/code/codeHighlighting';
	import { chatDB } from '@openmates/ui/src/services/db';
	import { getCodeRunOutputForEmbed } from '@openmates/ui/src/services/db/codeRunOutputs';
	import { codeLineHighlightStore } from '@openmates/ui/src/stores/messageHighlightStore';
	import type { CodeRunOutput } from '@openmates/ui/src/types/chat';
	import type { Content } from '../pictures/results/fields';
	import { writtenBy, type CodeFile } from './codeFile';
	import { S } from './strings';

	let { content, id = '' }: { content: Content; id?: string } = $props();

	const file = $derived(content.file as CodeFile);
	const lines = $derived(highlightToLines(file.code, file.language));
	let run = $state.raw<CodeRunOutput | null>(null);
	const result = $derived(run ? writtenBy(run) : '');
	let box = $state<HTMLElement>();

	$effect(() => {
		const mine = id;
		if (!mine) return;
		let over = false;
		const arrived = (e: Event): void => {
			const output = (e as CustomEvent<CodeRunOutput>).detail;
			if (output.embed_id === mine) run = output;
		};
		window.addEventListener('codeRunOutputSynced', arrived);
		getCodeRunOutputForEmbed(chatDB, mine).then(
			(stored) => {
				if (!over && stored) run ??= stored;
			},
			(error: unknown) => console.error('[timeline/full] the last run could not be read', error)
		);
		return () => {
			over = true;
			window.removeEventListener('codeRunOutputSynced', arrived);
		};
	});

	/** The lines an answer points at. */
	const meant = $derived($codeLineHighlightStore);
	const isMeant = (n: number): boolean => !!meant && n >= meant.start && n <= meant.end;
	$effect(() => {
		if (meant) box?.querySelector(`[data-line="${meant.start}"]`)?.scrollIntoView({ block: 'center' });
	});
</script>

<!-- A wide line is reached by scrolling, also with the keys. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<pre class="code" tabindex="0" bind:this={box} data-testid="tl-code"><code>
		{#each lines as line, i (i)}
			<!-- eslint-disable-next-line svelte/no-at-html-tags -- cleaned by highlightToLines: only colour spans are left -->
			<span class:meant={isMeant(i + 1)} data-line={i + 1}>{@html line || ' '}</span>
		{/each}
	</code></pre>
{#if result}
	<div class="result" data-testid="tl-code-result"><small>{S.result}</small><b>{result}</b></div>
{/if}

<style>
	.code {
		box-sizing: border-box;
		max-width: 100%;
		margin: 16px 0 12px;
		padding: 17px 18px;
		overflow-x: auto;
		border-radius: 20px;
		background: #141a26;
		color: #e6ebf5;
		font:
			14.5px/1.65 ui-monospace,
			'DejaVu Sans Mono',
			monospace;
		tab-size: 4;
	}
	.code code {
		display: block;
		width: max-content;
		min-width: 100%;
		padding: 0;
		background: none;
		color: inherit;
		font: inherit;
		/* Only the lines themselves keep their spaces, not the gaps between them. */
		white-space: normal;
	}
	.code span[data-line] {
		display: block;
		white-space: pre;
	}
	.code :global([class*='hljs-']) {
		color: inherit;
	}
	.code .meant {
		background: rgb(143 180 255 / 0.22);
	}
	.code :global(:is(.hljs-keyword, .hljs-built_in, .hljs-literal, .hljs-tag, .hljs-name, .hljs-attr)) {
		color: #8fb4ff;
	}
	.code :global(:is(.hljs-string, .hljs-regexp, .hljs-number)) {
		color: #a5e0a0;
	}
	.code :global(:is(.hljs-comment, .hljs-quote, .hljs-meta)) {
		color: #8b95a8;
	}
	.result {
		display: grid;
		gap: 3px;
		padding: 13px 18px 15px;
		border-radius: 20px;
		background: var(--btn);
	}
	.result small {
		font-size: 14px;
		color: var(--mut);
	}
	.result b {
		font-size: 18px;
		font-weight: 600;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
</style>
