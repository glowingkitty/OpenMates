<!--
  ModelSign: the logo of a model with its strength bars on the corner, as the current app's model
  choice shows it (ComposerModelSelector): the app's own SettingsCapabilityScale, in that small size.
-->
<script lang="ts">
	import { text } from '@repo/ui';
	import SettingsCapabilityScale from '@openmates/ui/src/components/settings/elements/SettingsCapabilityScale.svelte';
	import type { AIModelMetadata } from '@openmates/ui/src/data/modelsMetadata';
	import { getProviderIconUrl } from '@openmates/ui/src/data/providerIcons';
	import { getModelCapabilityLevel } from '@openmates/ui/src/utils/aiModelDisplay';

	let { model, size = 26 }: { model: AIModelMetadata; size?: number } = $props();
	const level = $derived(getModelCapabilityLevel(model));
</script>

<span class="model-sign" style:width="{size}px" style:height="{size}px">
	<img src={getProviderIconUrl(model.logo_svg)} alt="" />
	<span class="strength">
		<SettingsCapabilityScale {level} label={$text(`settings.ai_ask.ai_ask_settings.capability_${level}`)} compact data-testid="tl-model-strength" />
	</span>
</span>

<style>
	.model-sign {
		position: relative;
		display: inline-block;
		flex: none;
	}
	img {
		display: block;
		width: 100%;
		height: 100%;
		box-sizing: border-box;
		padding: 3px;
		border-radius: 8px;
		background: white;
		object-fit: contain;
	}
	/* Place and size as in the current app's model choice. */
	.strength {
		position: absolute;
		right: -8px;
		bottom: -8px;
		display: inline-flex;
		line-height: 1;
	}
	.strength :global(.capability-scale) {
		line-height: 1;
	}
	.strength :global(.capability-scale.compact .bars) {
		width: 16px;
		height: 16px;
		padding: 3px;
	}
</style>
