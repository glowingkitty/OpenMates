<!-- InCode: where the page can be checked: files on GitHub in one fixed version, and the day of the check. -->
<script lang="ts">
	import Icon from './Icon.svelte';
	import type { CodeLink } from './types';

	let { links, checked }: { links: CodeLink[]; checked?: string } = $props();
	const short = (path: string) => {
		const parts = path.split('/');
		return parts.at(-1) === 'specification.yml' || !parts.at(-1)?.includes('.') ? parts.slice(-2).join('/') : parts.at(-1);
	};
</script>

<h2 id="in-the-code"><Icon name="github" size={22} />In the code</h2>
<div class="box" data-testid="docs-in-code">
	{#each links as link (link.href + link.title)}
		<a href={link.href} target="_blank" rel="noopener"><span>{link.title}<small>{short(link.path)}</small></span><Icon name="open" size={18} /></a>
	{/each}
</div>
{#if checked}<p class="checked" data-testid="docs-checked"><Icon name="check" size={16} />Last checked against the code: {checked}</p>{/if}

<style>
	.box {
		padding: 5px 0;
		border-radius: 20px;
		background: var(--code);
	}
	a {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 12px 16px;
	}
	a span {
		flex: 1;
		color: var(--ink);
		font-weight: 600;
		font-size: 16px;
		line-height: 1.35;
	}
	a:hover span {
		text-decoration: underline;
	}
	small {
		display: block;
		color: var(--mut);
		font: 400 12.5px/1.4 var(--mono);
		overflow-wrap: anywhere;
	}
	.checked {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-top: -4px;
		color: var(--mut);
		font-size: 14.5px;
	}
</style>
