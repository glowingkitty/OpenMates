<!-- Proposal for the AI settings inside the Apple app. Uses the same settings elements as the app. -->
<script lang="ts">
  import { SettingsCard, SettingsDropdown, SettingsInfoBox, SettingsItem } from '../../settings/elements';
  import Before from './Before.svelte';

  let selection = $state('automatic');
  const options = [
    { value: 'automatic', label: 'Automatic' },
    { value: 'apple', label: 'Apple' },
    { value: 'voz', label: 'Voz' }
  ];
  const description: Record<string, string> = {
    automatic: 'Uses Apple when your device and language support it, and Voz otherwise.',
    apple: 'Uses Apple’s on-device model on supported devices and languages.',
    voz: 'Uses the Voz on-device model.'
  };
</script>

<Before>
  {#snippet transcription()}
    <SettingsCard padding="sm" ariaLabel="Offline transcription model">
      <SettingsItem type="heading" icon="settings" title="Offline transcription model" />
      <SettingsDropdown bind:value={selection} {options} ariaLabel="Offline transcription model" />
      <SettingsInfoBox type="info" plain tone="muted">{description[selection]}</SettingsInfoBox>
      <SettingsInfoBox type="info" plain tone="pricing" ariaLabel="Cost">On-device transcription uses no credits.</SettingsInfoBox>
    </SettingsCard>
  {/snippet}
</Before>
