<!-- AiCard: three steps from simple to demanding; the line says who chooses the models. -->
<script lang="ts">
	import { userProfile } from '@openmates/ui/src/stores/userProfile';
	import SettingCard from '../SettingCard.svelte';
	import { S } from '../strings';

	const own = $derived(
		Boolean($userProfile.default_ai_model_simple || $userProfile.default_ai_model_complex || $userProfile.default_ai_model_most_demanding)
	);
</script>

<SettingCard id="ai" tint="#e9e1fa" line={own ? S.cards.ai.own : S.cards.ai.auto}>
	{#snippet picture()}
		<span class="steps"><i style:height="34%"></i><i style:height="60%"></i><i style:height="86%"></i></span>
	{/snippet}
</SettingCard>

<style>
	.steps {
		display: flex;
		align-items: flex-end;
		justify-content: center;
		gap: 11px;
		width: 100%;
		height: 100%;
	}
	i {
		width: 32px;
		border-radius: 12px 12px 0 0;
		background: #b79bea;
	}
	i:nth-child(2) {
		background: #9270d9;
	}
	i:nth-child(3) {
		background: #6f48c2;
	}
</style>
