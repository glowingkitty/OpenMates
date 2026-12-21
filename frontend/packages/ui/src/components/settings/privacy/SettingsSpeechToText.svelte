<!--
  frontend/packages/ui/src/components/settings/privacy/SettingsSpeechToText.svelte

  Privacy settings section "Speech to text", shown only inside the Apple app
  (web interface shell). On-device transcription (Voz) is the default there; the
  toggle opts this device into paid cloud transcription and shows its cost.
  Below it, the on-device model state: ready, downloading, waiting for Wi-Fi
  (with a mobile data button), unsupported language or unavailable.
  Approved UI: /dev/preview/compare/on-device-speech-settings.
  Specification: specifications/features/apple-on-device-speech/specification.yml
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { text } from '../../../i18n/translations';
  import SettingsItem from '../../SettingsItem.svelte';
  import SettingsProgressBar from '../elements/SettingsProgressBar.svelte';
  import SettingsButton from '../elements/SettingsButton.svelte';
  import {
    CLOUD_TRANSCRIPTION_CREDITS_PER_MINUTE,
    VOZ_MODEL_BYTES,
    allowNativeSpeechDownloadOnCellular,
    cloudTranscriptionChosen,
    onNativeSpeechStatus,
    setCloudTranscriptionChosen,
    type NativeSpeechStatus,
  } from '../../../services/nativeSpeech';

  let {
    subscribe = onNativeSpeechStatus,
    allowMobileData = allowNativeSpeechDownloadOnCellular,
  }: {
    subscribe?: (listener: (value: NativeSpeechStatus) => void) => () => void;
    allowMobileData?: () => Promise<void>;
  } = $props();

  let status = $state<NativeSpeechStatus>({ state: 'unavailable' });
  let cloudOn = $state(cloudTranscriptionChosen());
  let allowing = $state(false);

  onMount(() => subscribe((value) => { status = value; }));

  const credits = { values: { credits: CLOUD_TRANSCRIPTION_CREDITS_PER_MINUTE } };
  let size = $derived({ values: { size: `${Math.round((status.bytes_total ?? VOZ_MODEL_BYTES) / 1_000_000)} MB` } });

  function toggleCloud(): void {
    cloudOn = !cloudOn;
    setCloudTranscriptionChosen(cloudOn);
  }

  async function allowCellular(): Promise<void> {
    allowing = true;
    try {
      await allowMobileData();
    } catch (error) {
      console.warn('[SettingsSpeechToText] could not allow the mobile data download:', error);
    } finally {
      allowing = false;
    }
  }
</script>

<div data-testid="settings-speech-to-text">
  <SettingsItem type="heading" icon="recordaudio" title={$text('settings.privacy.speech.title')} />
  <SettingsItem
    type="subsubmenu"
    icon="recordaudio"
    subtitleTop={$text('settings.privacy.speech.cloud_cost', credits)}
    title={$text('settings.privacy.speech.cloud_toggle')}
    hasToggle={true}
    checked={cloudOn}
    onClick={toggleCloud}
  />
  {#if cloudOn}
    <div class="settings-note" data-testid="speech-note-cloud"><p>{$text('settings.privacy.speech.note_cloud', credits)}</p></div>
  {:else if status.state === 'ready'}
    <div class="settings-note" data-testid="speech-note-device"><p>{$text('settings.privacy.speech.note_device')}</p></div>
  {:else if status.state === 'downloading'}
    <SettingsProgressBar
      value={Math.round((status.progress ?? 0) * 100)}
      label={$text('settings.privacy.speech.downloading', size)}
      showPercent={true}
    />
    <div class="settings-note" data-testid="speech-note-downloading"><p>{$text('settings.privacy.speech.note_downloading')}</p></div>
  {:else if status.state === 'waiting_for_wifi'}
    <div class="settings-note" data-testid="speech-note-wifi"><p>{$text('settings.privacy.speech.note_waiting_wifi', size)}</p></div>
    <div class="speech-actions">
      <SettingsButton variant="secondary" disabled={allowing} onClick={allowCellular}>
        {$text('settings.privacy.speech.download_cellular')}
      </SettingsButton>
    </div>
  {:else if status.state === 'unsupported_language'}
    <div class="settings-note" data-testid="speech-note-unsupported"><p>{$text('settings.privacy.speech.note_unsupported')}</p></div>
  {:else}
    <div class="settings-note" data-testid="speech-note-unavailable"><p>{$text('settings.privacy.speech.note_unavailable')}</p></div>
  {/if}
</div>

<style>
  .speech-actions { padding: 0 var(--spacing-10, 20px) var(--spacing-8, 16px); }
</style>
