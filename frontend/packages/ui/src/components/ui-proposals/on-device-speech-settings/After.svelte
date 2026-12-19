<!--
  UI proposal (TASK-753): the "Speech to text" section of Settings > Privacy in the Apple app.
  On-device transcription (Voz) is the default there; a toggle opts into cloud transcription
  and shows its cost. Below it, the model status: ready, downloading, waiting for Wi-Fi (with
  a mobile-data button) or a language the model does not cover. Shown only in the Apple app.
  Built only from existing settings elements; fixture text only, never imported by product code.
  Variants: current (today's page, no section), ready, cloud, downloading, waitingForWifi, unsupported.
-->
<script lang="ts">
  import SettingsItem from '../../SettingsItem.svelte';
  import SettingsProgressBar from '../../settings/elements/SettingsProgressBar.svelte';
  import SettingsButton from '../../settings/elements/SettingsButton.svelte';

  let {
    behaviour = 'proposed',
    state: modelState = 'ready',
    cloud = false,
    progress = 42,
  }: {
    behaviour?: 'current' | 'proposed';
    state?: 'ready' | 'downloading' | 'waiting_for_wifi' | 'unsupported_language';
    cloud?: boolean;
    progress?: number;
  } = $props();

  let cloudOn = $state(false);
  $effect(() => { cloudOn = cloud; });
</script>

<div class="proposal-page">
  <SettingsItem type="heading" icon="anonym" title="Anonymization" />
  <SettingsItem type="subsubmenu" icon="anonym" subtitleTop="Chats" title="Hide personal data"
    hasToggle={true} checked={true} onClick={() => {}} />

  {#if behaviour === 'proposed'}
    <SettingsItem type="heading" icon="recordaudio" title="Speech to text" />
    <SettingsItem
      type="subsubmenu"
      icon="recordaudio"
      subtitleTop="More accurate · 15 credits/min"
      title="Cloud transcription"
      hasToggle={true}
      checked={cloudOn}
      onClick={() => (cloudOn = !cloudOn)}
    />
    {#if cloudOn}
      <div class="settings-note"><p>Your recordings are sent to our speech provider and turned into text there. Uses 15 credits per minute.</p></div>
    {:else if modelState === 'ready'}
      <div class="settings-note"><p>Your speech is turned into text on this iPhone. Nothing is sent and it costs no credits. Slightly less accurate than cloud transcription.</p></div>
    {:else if modelState === 'downloading'}
      <SettingsProgressBar value={progress} label="Downloading the speech model (337 MB)" showPercent={true} />
      <div class="settings-note"><p>Until the download finishes, speech is transcribed in the cloud.</p></div>
    {:else if modelState === 'waiting_for_wifi'}
      <div class="settings-note"><p>The speech model (337 MB) downloads on Wi-Fi. Until then, speech is transcribed in the cloud.</p></div>
      <div class="proposal-actions">
        <SettingsButton variant="secondary" onClick={() => {}}>Download over mobile data</SettingsButton>
      </div>
    {:else}
      <div class="settings-note"><p>On-device transcription doesn't support your language yet, so speech is transcribed in the cloud.</p></div>
    {/if}
  {/if}

  <SettingsItem type="heading" icon="delete" title="Auto deletion" />
  <SettingsItem type="subsubmenu" icon="chat" subtitleTop="Chats" title="After 90 days"
    hasModifyButton={true} onModifyClick={() => {}} />
</div>

<style>
  .proposal-page { max-width: 420px; }
  .proposal-actions { padding: 0 var(--spacing-10, 20px) var(--spacing-8, 16px); }
</style>
