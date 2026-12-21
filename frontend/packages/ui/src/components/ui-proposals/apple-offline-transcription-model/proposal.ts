import type { UiProposal } from '../types';
import currentSettings from './current-settings.png';
import proposedSettings from './proposed-settings.png';

const directory = 'ui-proposals/apple-offline-transcription-model';
const proposal: UiProposal = {
  title: 'Offline transcription model in Apple app settings',
  summary: 'AI settings in the Apple app gain a model picker. Automatic uses Apple on a supported device and language, and Voz otherwise. The preference is stored on the device.',
  reuses: ['SettingsPageContainer', 'SettingsPageHeader', 'SettingsModelPreferenceItem', 'SettingsCard', 'SettingsItem', 'SettingsDropdown', 'SettingsInfoBox'],
  before: { component: `${directory}/Before` },
  beforeCapture: { url: currentSettings, width: 390, top: 24 },
  after: { component: `${directory}/After` },
  afterCapture: { url: proposedSettings, width: 390, top: 24 },
  width: 390,
  height: 758
};

export default proposal;
