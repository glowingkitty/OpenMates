/**
 * The privacy settings being read again while a message is prepared.
 *
 * The first account sync after a page reload makes personalDataStore read the encrypted settings
 * again, also when nothing changed. Until that is done it reports them as not ready. A send that is
 * already being prepared waits here and then makes its complete check; it never goes on without it.
 */
import { derived, get } from "svelte/store";
import { authStore } from "../../../stores/authStore";
import { personalDataStore } from "../../../stores/personalDataStore";
import { userProfile } from "../../../stores/userProfile";

/** All waiting of one send together. After this its own check stops it, as before. */
export const PRIVACY_SETTINGS_READ_LIMIT_MS = 5_000;

let reads = 0;
let watching = false;

/**
 * How often the settings stopped being ready. A scan during which this number moved is not a full
 * one: while the settings are read the on-device model is off and only the pattern check answers.
 */
export function privacySettingsReads(): number {
  if (!watching) {
    watching = true;
    personalDataStore.enhancementReady.subscribe((ready) => { if (!ready) reads += 1; });
  }
  return reads;
}

/** Resolves once the settings are read, the sender is no longer the same, or the time is over. */
async function untilRead(senderIsCurrent: () => boolean, limitMs: number): Promise<void> {
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      // The first call can come while subscribing, before there is anything to unsubscribe.
      queueMicrotask(() => unsubscribe());
      resolve();
    };
    const timer = setTimeout(done, limitMs);
    const unsubscribe = derived([personalDataStore.enhancementReady, authStore, userProfile], () => ({})).subscribe(() => {
      if (get(personalDataStore.enhancementReady) || !senderIsCurrent()) done();
    });
  });
}

/** The waiting of one send: shared by its parallel steps and limited in total. */
export interface PrivacySettingsWait {
  /** Whether there is something to wait for: asked again right after waiting, with no pause before the check. */
  needed(): boolean;
  untilRead(): Promise<void>;
}

export function createPrivacySettingsWait(senderIsCurrent: () => boolean): PrivacySettingsWait {
  let leftMs = PRIVACY_SETTINGS_READ_LIMIT_MS;
  let waiting: Promise<void> | null = null;
  const needed = () => !get(personalDataStore.enhancementReady) && leftMs > 0 && senderIsCurrent();
  return {
    needed,
    async untilRead() {
      if (!needed()) return;
      if (!waiting) {
        const since = Date.now();
        waiting = untilRead(senderIsCurrent, leftMs).finally(() => {
          leftMs -= Date.now() - since;
          waiting = null;
        });
      }
      await waiting;
    },
  };
}
