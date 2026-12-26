<!--
  AI: which model answers, and what comes with an answer (drawing `PG.ai`). The three columns show
  what is set; choosing a model by hand has no page here yet, so they are not buttons.
-->
<script lang="ts">
	import { modelsMetadata } from '@openmates/ui/src/data/modelsMetadata';
	import { userProfile } from '@openmates/ui/src/stores/userProfile';
	import { aiModelSelectionValue } from '@openmates/ui/src/utils/aiModelSelection';
	import ModelSign from '../../input/ModelSign.svelte';
	import SettingGroup from '../SettingGroup.svelte';
	import SettingRow from '../SettingRow.svelte';
	import { saveAiSwitch, saveEuServers } from '../save';
	import { S } from '../strings';

	const modelOf = (value: string | null | undefined) => (value ? modelsMetadata.find((m) => aiModelSelectionValue(m) === value) : undefined);
	const tiers = $derived([
		{ id: 'simple', name: S.ai.simple, note: S.ai.simpleNote, height: 34, value: $userProfile.default_ai_model_simple },
		{ id: 'complex', name: S.ai.complex, note: S.ai.complexNote, height: 62, value: $userProfile.default_ai_model_complex },
		{ id: 'most', name: S.ai.most, note: S.ai.mostNote, height: 90, value: $userProfile.default_ai_model_most_demanding }
	]);
</script>

<h1 class="hx">{S.ai.heading}</h1>
<div class="scl">
	{#each tiers as tier (tier.id)}
		{@const model = modelOf(tier.value)}
		<div data-testid="tl-set-tier-{tier.id}">
			<i style:height="{tier.height}px"></i><b>{tier.name}</b><small>{tier.note}</small>
			{#if model}<span class="sign"><ModelSign {model} /></span>{/if}
			<em>{model?.name ?? (tier.value || S.ai.auto)}</em>
		</div>
	{/each}
</div>
<SettingGroup>
	<SettingRow glyph="gl" title={S.ai.eu} note={S.ai.euNote} testId="tl-set-eu" checked={$userProfile.server_region_preference !== 'global'} onSwitch={saveEuServers} />
	<SettingRow glyph="fw" title={S.ai.followUp} note={S.ai.followUpNote} testId="tl-set-followup" checked={$userProfile.follow_up_suggestions_enabled !== false} onSwitch={(on) => saveAiSwitch('follow_up_suggestions_enabled', on)} />
	<SettingRow glyph="st3" title={S.ai.recommend} note={S.ai.recommendNote} testId="tl-set-recommend" checked={$userProfile.recommendations_enabled !== false} onSwitch={(on) => saveAiSwitch('recommendations_enabled', on)} />
</SettingGroup>

<style>
	.scl {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 10px;
		margin-bottom: 18px;
	}
	.scl div {
		display: flex;
		flex-direction: column;
		align-items: center;
		min-height: 222px;
		min-width: 0;
		padding: 12px 10px;
		box-sizing: border-box;
		border-radius: 20px;
		background: #e9e1fa;
		color: #17191e;
		text-align: center;
	}
	.scl div::before {
		content: '';
		flex: 1;
	}
	.scl i {
		width: 44px;
		margin-bottom: 11px;
		border-radius: 14px;
		background: #b79bea;
	}
	.scl div:nth-child(2) i {
		background: #9270d9;
	}
	.scl div:nth-child(3) i {
		background: #6f48c2;
	}
	.scl b {
		font-size: 14.5px;
		line-height: 1.15;
	}
	.scl small {
		margin: 3px 0 8px;
		color: #574c6e;
		font-size: 12.5px;
		line-height: 1.25;
	}
	.sign {
		margin: 0 8px 14px 0;
	}
	.scl em {
		max-width: 100%;
		padding: 4px 13px;
		box-sizing: border-box;
		border-radius: 12px;
		background: white;
		color: #5a37a8;
		font-size: 14px;
		font-style: normal;
		font-weight: 600;
		overflow-wrap: anywhere;
	}
</style>
