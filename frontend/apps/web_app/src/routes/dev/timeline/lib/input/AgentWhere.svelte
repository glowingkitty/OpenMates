<!--
  AgentWhere: one line above the words when a program on the person's own computer answers: which
  computer and folder it works in. For a new chat a tap opens the folders of that computer.
-->
<script lang="ts">
	import Glyph from '../core/Glyph.svelte';
	import { chooseAgent } from './modelChoice';
	import { foldersFor, localAgents } from './localAgents.svelte';
	import { S } from './strings';

	/** `fixed`: the folder of a chat that exists. */
	let { computer, folder, fixed }: { computer: string; folder: string; fixed: boolean } = $props();

	let open = $state(false);
	const folders = $derived(!fixed && localAgents.chosen ? foldersFor(localAgents.choices, localAgents.chosen) : []);
</script>

{#if fixed}
	<p class="where" data-testid="tl-agent-where"><Glyph name="dv2" size={18} /><span>{S.where(computer, folder)}</span></p>
{:else}
	<button class="where" aria-expanded={open} aria-label="{S.where(computer, folder)}. {S.changeFolder}" onclick={() => (open = !open)} data-testid="tl-agent-where">
		<Glyph name="dv2" size={18} /><span>{S.where(computer, folder)}</span><Glyph name="d" size={15} width={2.6} />
	</button>
	{#if open}
		<div class="folders">
			{#each folders as choice (choice.sourceId)}
				{@const sel = choice.sourceId === localAgents.chosen?.sourceId}
				<button
					aria-pressed={sel}
					onclick={() => {
						chooseAgent(choice);
						open = false;
					}}
					data-testid="tl-agent-folder"
				>
					<span>{choice.folder}</span>{#if sel}<Glyph name="ck" size={18} width={2.8} />{/if}
				</button>
			{/each}
		</div>
	{/if}
{/if}

<style>
	.where {
		display: flex;
		align-items: center;
		gap: 6px;
		max-width: 100%;
		margin: 0 8px 6px 0;
		padding: 0;
		font-size: 14.5px;
		font-weight: 600;
		color: var(--mut);
	}
	button.where {
		/* A finger needs more room than the line is high. */
		min-height: 44px;
		margin: -12px 8px -6px 0;
	}
	span {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.folders {
		max-height: 220px;
		overflow: auto;
		margin: 0 8px 8px -8px;
	}
	.folders button {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		width: 100%;
		min-height: 44px;
		padding: 0 12px;
		border-radius: 14px;
		font-size: 15.5px;
		font-weight: 500;
	}
	[aria-pressed='true'] {
		background: var(--btn);
		color: var(--bi);
	}
</style>
