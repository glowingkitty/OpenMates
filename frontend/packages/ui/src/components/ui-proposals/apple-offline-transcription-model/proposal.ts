import type { UiProposal } from '../types';
import currentSettings from './current-settings.png';
import proposedSettings from './proposed-settings.png';

const directory = 'ui-proposals/apple-offline-transcription-model';
const proposal: UiProposal = {
  title: 'Offline transcription model in Apple app settings',
  summary: 'AI settings in the Apple app gain a model picker. Automatic uses Apple on a supported device and language, and Voz otherwise. The preference is stored on the device.',
  reuses: ['SettingsPageHeader', 'SettingsModelPreferenceItem', 'SettingsItem', 'SettingsDropdown'],
  before: { component: `${directory}/Before` },
  beforeCapture: { url: currentSettings, width: 1200, top: -192 },
  after: { component: `${directory}/After` },
  afterCapture: { url: proposedSettings, width: 1200, top: -86 },
  width: 390,
  height: 710
};

export default proposal;
