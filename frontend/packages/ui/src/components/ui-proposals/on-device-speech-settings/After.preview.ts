// figma-visual-proof: not-required (UI proposal fixture; reviewed by the owner on /dev/preview/compare)
/**
 * Fixture for the on-device speech settings proposal (TASK-753).
 * Access at: /dev/preview/ui-proposals/on-device-speech-settings/After
 */
const ready = { behaviour: 'proposed', state: 'ready', cloud: false, progress: 42 };

export default ready;
export const variants = {
  current: { ...ready, behaviour: 'current' },
  ready,
  cloud: { ...ready, cloud: true },
  downloading: { ...ready, state: 'downloading' },
  waitingForWifi: { ...ready, state: 'waiting_for_wifi' },
  unsupported: { ...ready, state: 'unsupported_language' },
};
