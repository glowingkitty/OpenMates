<!--
  ModelList: "Choose a model", all models with prices, from the existing model data and the
  same filter as the current composer's picker (ComposerModelSelector: ai.ask models, the
  user's disabled models and servers, healthy providers). Prices are the existing credit
  rates (tokens per credit); the strength bars and the flag of the country where the text is
  processed are the ones of that picker. Picking one routes the next messages to it (modelChoice.ts).
  Styled like the prototype's model menu (`.mm`); the prototype has no picture of the list.
-->
<script lang="ts">
	import { modelsMetadata, type AIModelMetadata } from '@openmates/ui/src/data/modelsMetadata';
	import { isProviderHealthy } from '@openmates/ui/src/stores/appHealthStore';
	import { userProfile } from '@openmates/ui/src/stores/userProfile';
	import {
		compareAiModels,
		compareAiProviders,
		getAiProviderDisplay,
		getModelServerFlag,
		isEligibleLegacyAiModel
	} from '@openmates/ui/src/utils/aiModelDisplay';
	import { aiModelSelectionValue } from '@openmates/ui/src/utils/aiModelSelection';
	import { formatTokensPerCredit } from '@openmates/ui/src/utils/tokenRateFormat';
	import Glyph from '../core/Glyph.svelte';
	import ModelSign from './ModelSign.svelte';
	import { input } from './inputState.svelte';
	import { chooseModel } from './modelChoice';
	import { S } from './strings';

	const models = $derived(
		modelsMetadata.filter(
			(m) =>
				m.for_app_skill === 'ai.ask' &&
				(!m.legacy_model || isEligibleLegacyAiModel(m)) &&
				!$userProfile.disabled_ai_models?.includes(m.id) &&
				!!m.servers?.some(
					(s) =>
						!$userProfile.disabled_ai_servers?.[m.id]?.includes(s.id) && $isProviderHealthy(s.id)
				)
		)
	);

	const groups = $derived.by(() => {
		const byProvider = new Map<string, AIModelMetadata[]>();
		for (const m of models) byProvider.set(m.provider_id, [...(byProvider.get(m.provider_id) ?? []), m]);
		return [...byProvider.values()]
			.map((list) => list.sort(compareAiModels))
			.sort((a, b) => compareAiProviders(a[0], b[0]));
	});

	const servers = $derived($userProfile.server_region_preference === 'global' ? 'global' : 'eu');

	function price(m: AIModelMetadata): string {
		const i = m.pricing?.input_tokens_per_credit;
		const o = m.pricing?.output_tokens_per_credit;
		if (!i || !o) return '';
		return `1 credit per ${formatTokensPerCredit(i)} tokens in · ${formatTokensPerCredit(o)} out`;
	}

	function pick(m: AIModelMetadata): void {
		chooseModel(aiModelSelectionValue(m), m.name);
		input.modelListOpen = false;
	}
</script>

<div class="ats">
	<div class="mm list" data-testid="tl-model-list" role="dialog" aria-label={S.model.listTitle}>
		<div class="hd">
			<b>{S.model.listTitle}</b>
			<button class="x" data-testid="tl-model-list-close" aria-label={S.close} onclick={() => (input.modelListOpen = false)}
				><Glyph name="x" size={20} /></button
			>
		</div>
		<div class="sc">
			{#each groups as list (list[0].provider_id)}
				<h4>{getAiProviderDisplay(list[0].provider_id, list[0].provider_name).brandName}</h4>
				{#each list as m (m.id)}
					{@const sel = input.model === 'chosen' && input.chosenModelId === aiModelSelectionValue(m)}
					<button data-testid="tl-model-item" aria-pressed={sel} onclick={() => pick(m)}>
						<ModelSign model={m} />
						<span><b>{m.name} <i data-testid="tl-model-flag">{getModelServerFlag(m, servers)}</i></b><small>{price(m)}</small></span>
						{#if sel}<Glyph name="ck" size={20} width={2.8} />{/if}
					</button>
				{/each}
			{/each}
		</div>
	</div>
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
	.hd {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 6px 6px 6px 14px;
		font-size: 16.5px;
	}
	.x {
		width: 40px;
		height: 40px;
		border-radius: 50%;
		display: grid;
		place-items: center;
		color: var(--mut);
	}
	.sc {
		max-height: min(52vh, 420px);
		overflow-y: auto;
		scrollbar-width: none;
	}
	h4 {
		font-size: 13.5px;
		font-weight: 500;
		color: var(--mut);
		padding: 12px 14px 4px;
	}
	button[data-testid='tl-model-item'] {
		display: flex;
		align-items: center;
		gap: 14px;
		width: 100%;
		padding: 10px 14px;
		border-radius: 18px;
	}
	i {
		font-style: normal;
	}
	button span {
		flex: 1;
	}
	[aria-pressed='true'] {
		background: var(--btn);
		color: var(--bi);
	}
	b {
		display: block;
		font-weight: 600;
	}
	small {
		font-size: 13.5px;
		color: var(--mut);
	}
</style>
