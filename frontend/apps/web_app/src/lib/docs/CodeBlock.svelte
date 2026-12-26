<!-- CodeBlock: commands one below the other, each with its own copy button; longer code with one. -->
<script lang="ts">
	import CopyButton from './CopyButton.svelte';

	let { parts, shell }: { parts: string[]; shell: boolean } = $props();
</script>

<div class="codes" data-testid="docs-code">
	{#each parts as part (part)}
		<div class="line" class:long={!shell}>
			<pre tabindex="-1">{part}</pre>
			<CopyButton text={part} name={shell ? 'Copy this command' : 'Copy this code'} />
		</div>
	{/each}
</div>

<style>
	.codes {
		display: grid;
		gap: 8px;
	}
	.line {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 7px 8px 7px 16px;
		border-radius: 18px;
		background: var(--code);
	}
	.long {
		align-items: flex-start;
		padding: 8px 8px 14px 16px;
	}
	pre {
		flex: 1;
		margin: 0;
		padding: 0;
		border: 0;
		background: none;
		color: var(--ink);
		font: 500 13.5px/1.6 var(--mono);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.long pre {
		padding-top: 9px;
	}
</style>
