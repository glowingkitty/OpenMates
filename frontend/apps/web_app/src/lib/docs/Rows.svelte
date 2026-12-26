<!-- Rows: one below the other with a symbol, a bold title, small words and, at the end, a value or a symbol. -->
<script lang="ts">
	import Html from './Html.svelte';
	import Icon from './Icon.svelte';
	import type { Item } from './types';

	let { items }: { items: Item[] } = $props();
	const SAYS: Record<string, string> = { lock: 'Closed for others', visible: 'Can read it' };
</script>

<ul data-testid="docs-rows">
	{#each items as item (item.title)}
		<li>
			{#if item.icon}<Icon name={item.icon} size={25} />{/if}
			<span class="words">
				{#if item.href}<a href={item.href}>{item.title}</a>{:else}{item.title}{/if}
				{#if item.text}<small><Html html={item.text} /></small>{/if}
			</span>
			{#if item.value}<b>{item.value}</b>{/if}
			{#if item.end}<span class="end {item.end}" title={SAYS[item.end]}><Icon name={item.end} size={23} /></span>{/if}
		</li>
	{/each}
</ul>

<style>
	ul {
		margin-top: -8px;
	}
	li {
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 13px 0;
		border-bottom: 1px solid var(--line);
	}
	li > :global(i) {
		color: var(--bi);
	}
	.words {
		flex: 1;
		font-weight: 600;
		font-size: 16.5px;
		line-height: 1.3;
		overflow-wrap: anywhere;
	}
	small {
		display: block;
		margin-top: 2px;
		color: var(--mut);
		font-weight: 400;
		font-size: 15px;
		line-height: 1.4;
	}
	b {
		font-size: 16.5px;
		white-space: nowrap;
	}
	.end {
		color: var(--mut);
		line-height: 0;
	}
	.lock {
		color: var(--ok);
	}
</style>
