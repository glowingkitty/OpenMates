/**
 * Public iPhone/iPad beta (TASK-8596): the TestFlight link and the device check that
 * decides who is offered it. iPadOS Safari reports a Mac user agent, so an iPad is
 * recognised by a Mac platform with several touch points. Visitors already inside the
 * native app (its web shell adds "OpenMatesApp/" to the user agent) are never offered it.
 */

/** Public TestFlight link of the "40C3 testers" group (enabled 22 Dec 2026, 10,000 testers). */
export const TESTFLIGHT_PUBLIC_URL = 'https://testflight.apple.com/join/jbHpeV9F';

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

/** True for an iPhone or iPad browser outside the native app: the visitors offered the beta. */
export function shouldOfferIosBeta(signals: DeviceSignals): boolean {
  if (isInsideNativeApp(signals.userAgent)) return false;
  const device = detectAppleBetaDevice(signals);
  return device === 'iphone' || device === 'ipad';
}

export function currentDeviceSignals(): DeviceSignals {
  return { userAgent: navigator.userAgent, platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints };
}
