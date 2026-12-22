// Device check for offering the public iPhone/iPad beta (TASK-8596).
// contract-test-file: infrastructure
import { describe, expect, it } from 'vitest';
import { detectAppleBetaDevice, shouldOfferIosBeta } from '@repo/public-site/appleBeta';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP_MODE = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15';
const NATIVE_SHELL = `${IPHONE} OpenMatesApp/0.37.0 (124) OpenMatesServerPicker/1`;
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';

describe('apple beta device check', () => {
  it('recognises an iPhone and offers the beta', () => {
    expect(detectAppleBetaDevice({ userAgent: IPHONE, platform: 'iPhone', maxTouchPoints: 5 })).toBe('iphone');
    expect(shouldOfferIosBeta({ userAgent: IPHONE, platform: 'iPhone', maxTouchPoints: 5 })).toBe(true);
  });

  it('recognises an iPad that reports a Mac user agent by its touch points', () => {
    const signals = { userAgent: IPAD_DESKTOP_MODE, platform: 'MacIntel', maxTouchPoints: 5 };
    expect(detectAppleBetaDevice(signals)).toBe('ipad');
    expect(shouldOfferIosBeta(signals)).toBe(true);
  });

  it('keeps a real Mac on the web app', () => {
    const signals = { userAgent: IPAD_DESKTOP_MODE, platform: 'MacIntel', maxTouchPoints: 0 };
    expect(detectAppleBetaDevice(signals)).toBe('mac');
    expect(shouldOfferIosBeta(signals)).toBe(false);
  });

  it('never offers the beta inside the native app or on other devices', () => {
    expect(shouldOfferIosBeta({ userAgent: NATIVE_SHELL, platform: 'iPhone', maxTouchPoints: 5 })).toBe(false);
    expect(shouldOfferIosBeta({ userAgent: ANDROID, platform: 'Linux armv8l', maxTouchPoints: 5 })).toBe(false);
  });
});
