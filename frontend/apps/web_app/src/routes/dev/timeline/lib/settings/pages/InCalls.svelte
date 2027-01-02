<!-- In calls: which model talks to the person. A tap chooses; it counts for the web and the iPhone app. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { modelsMetadata } from '@openmates/ui/src/data/modelsMetadata';
	import { featureAvailabilityStore, initializeFeatureAvailability } from '@openmates/ui/src/stores/appSkillsStore';
	import { userProfile } from '@openmates/ui/src/stores/userProfile';
	import { aiModelSelectionValue } from '@openmates/ui/src/utils/aiModelSelection';
	import { agentsOn } from '../../input/localAgents.svelte';
	import { modelPrice } from '../../input/modelPrice';
	import { callChoice, loadCallChoice } from '../callChoice.svelte';
	import { CALL_MODELS, callModel } from '../callModels';
	import SettingGroup from '../SettingGroup.svelte';
	import SettingRow from '../SettingRow.svelte';
	import { saveCallModel } from '../save';
	import { S } from '../strings';
	import { G } from '../stringsAgents';

	let saving = $state(false);
	let failed = $state(false);
	const chosen = $derived(callModel($userProfile.default_ai_model_voice_call));
	const models = modelsMetadata.filter((model) => CALL_MODELS.some((id) => id === aiModelSelectionValue(model)));
	onMount(() => {
		void initializeFeatureAvailability();
		void loadCallChoice();
	});

	async function choose(model: string): Promise<void> {
		if (saving || model === chosen) return;
		saving = true;
		failed = false;
		try {
			await saveCallModel(model);
		} catch (error) {
			failed = true;
			console.error('[timeline/settings] The model for calls could not be saved:', error);
		} finally {
			saving = false;
		}
	}
</script>

{#if agentsOn($featureAvailabilityStore) && callChoice.counts}
	<h1 class="hx">{G.calls.heading}</h1>
	<SettingGroup>
		{#each CALL_MODELS as id, place (id)}
			{@const model = models.find((m) => aiModelSelectionValue(m) === id)}
			{#if model}
				<SettingRow
					logo={model.logo_svg}
					title={model.name}
					note={place === 0 ? modelPrice(model, ', ') : G.calls.haikuNote}
					testId="tl-set-call-model-{model.id}"
					chosen={chosen === id}
					disabled={saving}
					onOpen={() => void choose(id)}
				/>
			{/if}
		{/each}
	</SettingGroup>
	{#if failed}<p class="tx bad" role="alert" data-testid="tl-set-call-model-error">{S.notSaved}</p>{/if}
	<p class="tx">{G.calls.text}</p>
{:else if $featureAvailabilityStore.initialized && callChoice.known}
	<p class="tx">{S.pageNotHere}</p>
{/if}
