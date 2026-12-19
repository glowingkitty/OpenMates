import type { UiProposal } from '../types';

/** Owner decision 19 Dec (TASK-753): on-device is the Apple default; a privacy switch opts into cloud and shows the cost. */
const proposal: UiProposal = {
  title: 'Apple app: "Speech to text" in Privacy settings (cloud transcription switch + model status)',
  summary:
    'Left: Privacy settings today. Right: a new "Speech to text" section, shown only in the Apple app. The "Cloud transcription" switch is off by default (speech is turned into text on the iPhone, free) and its subtitle shows the cost: "More accurate · 15 credits/min". The note under it says what happens now. Other variants: cloud (switch on), downloading (progress bar), waitingForWifi (button "Download over mobile data"), unsupported (language not covered, cloud is used).',
  reuses: [
    'SettingsItem (heading and toggle row, as in the other privacy toggles)',
    'settings.css .settings-note (explanation under the toggle)',
    'settings/elements/SettingsProgressBar (model download)',
    'settings/elements/SettingsButton secondary (mobile-data download)'
  ],
  before: { component: 'ui-proposals/on-device-speech-settings/After', variant: 'current' },
  after: { component: 'ui-proposals/on-device-speech-settings/After', variant: 'ready' },
  width: 440,
  height: 560
};

export default proposal;
