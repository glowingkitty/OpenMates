/**
 * Fictional on-device speech states for the Privacy "Speech to text" section
 * (Apple app only). The fixture status source keeps the preview free of the
 * native bridge; "Download over mobile data" moves waiting_for_wifi to downloading.
 */
import type { NativeSpeechStatus } from '../../../services/nativeSpeech';

function fixture(initial: NativeSpeechStatus) {
  let listener: ((value: NativeSpeechStatus) => void) | null = null;
  return {
    subscribe: (next: (value: NativeSpeechStatus) => void) => {
      listener = next;
      next(initial);
      return () => { listener = null; };
    },
    allowMobileData: async () => {
      listener?.({ state: 'downloading', progress: 0.05, bytes_total: 336_665_673 });
    },
  };
}

const defaults = fixture({ state: 'ready' });
export default defaults;
export const variants = {
  downloading: fixture({ state: 'downloading', progress: 0.42, bytes_total: 336_665_673 }),
  waitingForWifi: fixture({ state: 'waiting_for_wifi', progress: 0, bytes_total: 336_665_673 }),
  unsupported: fixture({ state: 'unsupported_language' }),
  unavailable: fixture({ state: 'unavailable' }),
};
