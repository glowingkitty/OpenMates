<!-- Your subscription: nothing is connected yet: the three steps to use the own plan, with the command to copy. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { featureAvailabilityStore, initializeFeatureAvailability } from '@openmates/ui/src/stores/appSkillsStore';
	import { copyToClipboard } from '@openmates/ui/src/utils/clipboardUtils';
	import Glyph from '../../core/Glyph.svelte';
	import { agentsOn } from '../../input/localAgents.svelte';
	import { S } from '../strings';
	import { G } from '../stringsAgents';

	let copied = $state(false);
	onMount(() => void initializeFeatureAvailability());

	async function copy(): Promise<void> {
		copied = (await copyToClipboard(G.steps.command)).success;
	}
</script>

{#if agentsOn($featureAvailabilityStore)}
	<h1 class="hx">{G.steps.heading}</h1>
	<ol class="srs" data-testid="tl-set-connect-steps">
		<li><u>1</u><span>{G.steps.install}</span></li>
		<li>
			<u>2</u>
			<span>
				{G.steps.start}
				<button class="code" onclick={() => void copy()} aria-label="{copied ? G.steps.copied : G.steps.copy}: {G.steps.command}" data-testid="tl-set-connect-copy">
					<code>{#each G.steps.command.split(' ') as word, place (word)}{place ? ' ' : ''}<span>{word}</span>{/each}</code><Glyph name={copied ? 'ck' : 'cp'} size={18} />
				</button>
			</span>
		</li>
		<li><u>3</u><span>{G.steps.done}</span></li>
	</ol>
	<p class="tx">{G.steps.text}</p>
{:else if $featureAvailabilityStore.initialized}
	<p class="tx">{S.pageNotHere}</p>
{/if}

<style>
	ol {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		gap: 13px;
		padding: 14px 17px;
		position: relative;
		font-size: 16px;
		line-height: 1.4;
	}
	li + li::before {
		content: '';
		position: absolute;
		inset: 0 0 auto 17px;
		height: 1px;
		background: var(--line);
	}
	u {
		display: grid;
		place-items: center;
		flex: none;
		width: 26px;
		height: 26px;
		border-radius: 50%;
		background: var(--btn);
		color: var(--bi);
		font-size: 14px;
		font-weight: 600;
		text-decoration: none;
	}
	li > span {
		flex: 1;
		min-width: 0;
	}
	.code {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		width: 100%;
		min-height: 44px;
		box-sizing: border-box;
		margin-top: 9px;
		padding: 10px 13px;
		border-radius: 12px;
		background: var(--btn);
		text-align: left;
	}
	code {
		min-width: 0;
		padding: 0;
		background: none;
		color: inherit;
		font: 500 13.5px/1.5 ui-monospace, 'DejaVu Sans Mono', monospace;
	}
	/* a line ends between words, never inside an option */
	code span {
		white-space: nowrap;
	}
	.code > :global(svg) {
		flex: none;
		color: var(--bi);
	}
</style>
