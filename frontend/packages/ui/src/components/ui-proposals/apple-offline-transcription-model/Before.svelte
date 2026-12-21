<!-- Current AI settings rows around the proposed Apple-only setting. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import SettingsItem from '../../settings/elements/SettingsItem.svelte';
  import SettingsInfoBox from '../../settings/elements/SettingsInfoBox.svelte';
  import SettingsModelPreferenceItem from '../../settings/elements/SettingsModelPreferenceItem.svelte';
  import SettingsPageContainer from '../../settings/elements/SettingsPageContainer.svelte';
  import SettingsPageHeader from '../../settings/elements/SettingsPageHeader.svelte';

  let { transcription }: { transcription?: Snippet } = $props();
</script>

<div data-testid="apple-speech-settings-page">
<SettingsPageContainer>
  <SettingsPageHeader title="AI" />
  <SettingsInfoBox type="info" plain tone="pricing" ariaLabel="Pricing">
    Pricing: Prices vary by model. Premium models cost more credits per token.
  </SettingsInfoBox>
  <SettingsItem type="heading" icon="settings" title="Default models" />
  <SettingsModelPreferenceItem title="Simple requests" value="Automatic" capability="low" capabilityLabel="Low" onEdit={() => {}} />
  <SettingsModelPreferenceItem title="Complex requests" value="Automatic" capability="high" capabilityLabel="High" onEdit={() => {}} />
  <SettingsModelPreferenceItem title="Most demanding requests" value="Automatic" capability="max" capabilityLabel="Maximum" onEdit={() => {}} />
  {@render transcription?.()}
  <SettingsItem type="heading" icon="settings" title="Response settings" />
  <SettingsItem type="ai-row" icon="chat" title="Follow-up suggestions" hasToggle checked onClick={() => {}} />
</SettingsPageContainer>
</div>
