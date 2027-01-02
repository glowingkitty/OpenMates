<!--
  ModelMenu: model choice above the text field (prototype `.mm`, picture "model"). Auto,
  Fast and Thorough map onto the existing model selection (modelChoice.ts); "Choose a
  model" opens the full list with prices from the existing model data.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import AgentSign from './AgentSign.svelte';
	import { draftPlace } from './drafts';
	import { AGENTS, agentsByComputer, loadLocalAgents, localAgents, sameAgent, type AgentChoice } from './localAgents.svelte';
	import Glyph from '../core/Glyph.svelte';
	import ModelBars from './ModelBars.svelte';
	import { input, showToast } from './inputState.svelte';
	import { chooseAgent, setModelMode, type PresetMode } from './modelChoice';
	import { S } from './strings';

	const rows: { mode: PresetMode | 'chosen'; t: readonly [string, string]; bars: number }[] = [
		{ mode: 'auto', t: S.model.auto, bars: 0 },
		{ mode: 'fast', t: S.model.fast, bars: 1 },
		{ mode: 'thorough', t: S.model.thorough, bars: 3 },
		{ mode: 'chosen', t: S.model.choose, bars: 9 }
	];

	// A chat that exists keeps what answers it, so they are offered for a new one only.
	const computers = $derived(draftPlace() === '' ? agentsByComputer(localAgents.choices, localAgents.chosen) : []);
	onMount(() => {
		loadLocalAgents().catch((error: unknown) => console.warn('[timeline/input] reading the connected computers failed', error));
	});

	function pickAgent(choice: AgentChoice): void {
		chooseAgent(choice);
		input.modelOpen = false;
	}

	async function pick(mode: PresetMode | 'chosen'): Promise<void> {
		if (mode === 'chosen') {
			input.modelListOpen = true;
			input.modelOpen = false;
			return;
		}
		try {
			await setModelMode(mode);
			input.model = mode;
		} catch (err) {
			showToast(err instanceof Error ? err.message : String(err), true);
		}
		input.modelOpen = false;
	}
</script>

<div class="mm" data-testid="tl-model-menu">
	{#each rows as r (r.mode)}
		{#if r.mode === 'chosen'}
			{#each computers as { computer, agents } (computer)}
				<h4 data-testid="tl-model-computer">{S.model.onComputer(computer)}</h4>
				{#each agents as choice (choice.agent)}
					{@const sel = input.model === 'agent' && sameAgent(localAgents.chosen, choice)}
					<button aria-pressed={sel} onclick={() => pickAgent(choice)} data-testid="tl-model-agent" data-agent={choice.agent}>
						<AgentSign agent={choice.agent} size={30} />
						<span><b>{AGENTS[choice.agent].name}</b><small>{S.model.noCredits}</small></span>
						{#if sel}<Glyph name="ck" size={20} width={2.8} />{/if}
					</button>
				{/each}
			{/each}
		{/if}
		<button
			aria-pressed={input.model === r.mode}
			onclick={() => pick(r.mode)}
			data-testid="tl-model-{r.mode}"
		>
			{#if r.bars === 0}
				<i class="aic"><Glyph name="sp" size={21} /></i>
			{:else if r.bars === 9}
				<i class="aic"><Glyph name="li" size={21} width={2.2} /></i>
			{:else}
				<ModelBars n={r.bars} />
			{/if}
			<span><b>{r.t[0]}</b><small>{r.t[1]}</small></span>
			{#if input.model === r.mode}<Glyph name="ck" size={20} width={2.8} />{/if}
		</button>
	{/each}
</div>

<style>
	.mm {
		background: var(--card);
		border-radius: 26px;
		box-shadow: var(--sh);
		padding: 8px;
		margin: 0 12px 10px;
		position: relative;
		z-index: 23;
	}
	:global(.lap) .mm {
		width: 420px;
		margin: 0 auto 10px;
	}
	.mm button {
		display: flex;
		align-items: center;
		gap: 14px;
		width: 100%;
		padding: 10px 14px;
		border-radius: 18px;
		font-size: 16.5px;
	}
	.mm button span {
		flex: 1;
	}
	[aria-pressed='true'] {
		background: var(--btn);
		color: var(--bi);
	}
	h4 {
		margin: 0;
		padding: 11px 14px 3px;
		font-size: 13.5px;
		font-weight: 500;
		color: var(--mut);
	}
	b {
		display: block;
		font-weight: 600;
	}
	small {
		font-size: 14px;
		color: var(--mut);
	}
	.aic {
		width: 30px;
		height: 30px;
		display: grid;
		place-items: center;
		flex: none;
		color: var(--bi);
	}
</style>
