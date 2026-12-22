/**
 * Public Apple app beta (TASK-8596): the TestFlight link, the single launch switch and
 * the device check that decides who is offered it. iPadOS Safari reports a Mac user agent, so an iPad is
 * recognised by a Mac platform with several touch points. Visitors already inside the
 * native app (its web shell adds "OpenMatesApp/" to the user agent) are never offered it.
 */

/** Public TestFlight link of the "40C3 testers" group (enabled 22 Dec 2026, 10,000 testers). */
export const TESTFLIGHT_PUBLIC_URL = 'https://testflight.apple.com/join/jbHpeV9F';

/**
 * The one launch switch (owner, 22 Dec 2026). The landing "Get the app" button and
 * section, the newsletter without "Apple app beta updates" and the web app card ship
 * together with the Mac app, saying "iPhone, iPad and Mac" from the start. Keep this
 * false until the Mac build is in the external TestFlight group, then set it to true.
 */
export const APPLE_APP_BETA_LIVE = false;

/** Query parameter that shows the launch state before the switch, for dev checks and specs. */
export const APPLE_APP_BETA_PREVIEW_PARAM = 'apple_beta_preview';

/** True when the launch is live, or a page was opened with `?apple_beta_preview=1`. */
export function appleAppBetaEnabled(search = ''): boolean {
  return APPLE_APP_BETA_LIVE || new URLSearchParams(search).get(APPLE_APP_BETA_PREVIEW_PARAM) === '1';
}

export type AppleBetaDevice = 'iphone' | 'ipad' | 'mac' | 'other';

export interface DeviceSignals {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
}

export function isInsideNativeApp(userAgent: string): boolean {
  return /\bOpenMatesApp\//.test(userAgent);
}

export function detectAppleBetaDevice({ userAgent, platform = '', maxTouchPoints = 0 }: DeviceSignals): AppleBetaDevice {
  if (/\biPhone\b|\biPod\b/.test(userAgent) || platform === 'iPhone' || platform === 'iPod') return 'iphone';
  if (/\biPad\b/.test(userAgent) || platform === 'iPad') return 'ipad';
  const macLike = platform === 'MacIntel' || /\bMacintosh\b/.test(userAgent);
  if (macLike && maxTouchPoints > 1) return 'ipad';
  if (macLike) return 'mac';
  return 'other';
}

/** True for an iPhone, iPad or Mac browser outside the native app: the visitors offered the beta. */
export function shouldOfferAppleBeta(signals: DeviceSignals): boolean {
  if (isInsideNativeApp(signals.userAgent)) return false;
  return detectAppleBetaDevice(signals) !== 'other';
}

export function currentDeviceSignals(): DeviceSignals {
  return { userAgent: navigator.userAgent, platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints };
}
