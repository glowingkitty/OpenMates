<!-- Proposal for the AI settings inside the Apple app. Uses the same settings elements as the app. -->
<script lang="ts">
  import SettingsDropdown from '../../settings/elements/SettingsDropdown.svelte';
  import SettingsItem from '../../settings/elements/SettingsItem.svelte';
  import Before from './Before.svelte';

  let selection = $state('automatic');
  const options = [
    { value: 'automatic', label: 'Automatic' },
    { value: 'apple', label: 'Apple' },
    { value: 'voz', label: 'Voz' }
  ];
</script>

<Before>
  {#snippet transcription()}
    <SettingsItem type="heading" icon="settings" title="Offline transcription model" />
    <SettingsDropdown bind:value={selection} {options} ariaLabel="Offline transcription model" rich />
    <div class="settings-note">
      <p>Automatic uses Apple when your device and language support it, and Voz otherwise.</p>
    </div>
  {/snippet}
</Before>
