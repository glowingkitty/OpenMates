<!-- CopyButton: copies a text and says so. With a label it is a pill, without one only the symbol. -->
<script lang="ts">
	import Icon from './Icon.svelte';

	let { text, label = '', name = 'Copy', testid = 'docs-copy' }: { text: string | (() => Promise<string>); label?: string; name?: string; testid?: string } = $props();
	let mode = $state<'idle' | 'copied' | 'failed'>('idle');
	let timer: ReturnType<typeof setTimeout> | undefined;

	async function copy(): Promise<void> {
		clearTimeout(timer);
		try {
			await navigator.clipboard.writeText(typeof text === 'string' ? text : await text());
			mode = 'copied';
		} catch (error) {
			console.error('[docs] copying failed:', error);
			mode = 'failed';
		}
		timer = setTimeout(() => (mode = 'idle'), 2000);
	}
	const said = $derived(mode === 'copied' ? 'Copied' : mode === 'failed' ? 'Could not copy' : label);
</script>

<button class="copy" class:pill={label} type="button" aria-label={label ? undefined : name} data-testid={testid} data-state={mode} onclick={copy}>
	<Icon name={mode === 'copied' ? 'check' : 'copy'} size={18} />{#if label}<span>{said}</span>{/if}
</button>
<span class="said" role="status">{mode === 'idle' || label ? '' : said}</span>

<style>
	.copy {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 9px;
		flex: none;
		width: 44px;
		height: 44px;
		border-radius: 99px;
		background: var(--btn);
		color: var(--bi);
	}
	.copy.pill {
		width: auto;
		padding: 0 20px;
		background: var(--btn);
		color: var(--bi);
		font-weight: 600;
		font-size: 16px;
		white-space: nowrap;
	}
	.said {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
	}
</style>
