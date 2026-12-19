// Unit tests for the web side of the Apple app's web interface (TASK-4146).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config/api', () => ({ getApiEndpoint: (path: string) => `https://api.example.org${path}` }));

import {
  isNativeAppShell,
  nativeHaptic,
  registerNativeShellPush,
  unregisterNativeShellPush,
} from './nativeAppShell';

// Placeholder values only; no real APNs token.
const APNS_PLACEHOLDER = 'a'.repeat(64);
const postMessage = vi.fn();
const fetchMock = vi.fn();

const granted = {
  permission: 'granted',
  token: APNS_PLACEHOLDER,
  device_id: 'installation-1',
  environment: 'sandbox',
  encryption_version: 'x25519-aesgcm-v1',
  platform: 'apns',
  notification_public_key: 'public-key-placeholder',
};

function installShell(): void {
  window.__openmatesNativeShell = { platform: 'ios', bridgeVersion: 1 };
  window.webkit = { messageHandlers: { openmatesNative: { postMessage } } };
}

describe('nativeAppShell', () => {
  beforeEach(() => {
    postMessage.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    delete window.__openmatesNativeShell;
    delete window.webkit;
    vi.unstubAllGlobals();
  });

  // contract-test: supporting surface=gui.web assertions=apple-web-interface.bridge.app-origin-only
  it('is off in a normal browser, so nothing calls a bridge', async () => {
    expect(isNativeAppShell()).toBe(false);
    await unregisterNativeShellPush();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // contract-test: direct surface=gui.web assertions=apple-web-interface.push.web-registers-device
  it('registers the app installation with the signed-in session once allowed', async () => {
    installShell();
    postMessage.mockResolvedValue(granted);
    fetchMock.mockResolvedValue({ ok: true, status: 200 });

    await expect(registerNativeShellPush(true)).resolves.toBe('granted');

    expect(postMessage).toHaveBeenCalledWith({ type: 'push.registration', prompt: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.example.org/v1/notifications/register-device');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(JSON.parse(init.body)).toEqual({
      token: APNS_PLACEHOLDER,
      platform: 'apns',
      environment: 'sandbox',
      encryption_version: 'x25519-aesgcm-v1',
      device_id: 'installation-1',
      alerts_enabled: true,
      preview_enabled: true,
      notification_public_key: 'public-key-placeholder',
    });
  });

  // contract-test: direct surface=gui.web assertions=apple-web-interface.push.web-registers-device
  it('registers nothing while notifications are not allowed', async () => {
    installShell();
    postMessage.mockResolvedValue({ ...granted, permission: 'denied', token: undefined });
    await expect(registerNativeShellPush(true)).resolves.toBe('denied');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=apple-web-interface.push.web-registers-device
  it('reports a refused registration instead of hiding it', async () => {
    installShell();
    postMessage.mockResolvedValue(granted);
    fetchMock.mockResolvedValue({ ok: false, status: 401 });
    await expect(registerNativeShellPush(false)).rejects.toThrow('401');
  });

  // contract-test: direct surface=gui.web assertions=apple-web-interface.push.logout-unregisters
  it('removes the push target on logout without asking for permission', async () => {
    installShell();
    postMessage.mockResolvedValue(granted);
    fetchMock.mockResolvedValue({ ok: true, status: 200 });

    await unregisterNativeShellPush();

    expect(postMessage).toHaveBeenCalledWith({ type: 'push.registration', prompt: false });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.example.org/v1/notifications/unregister-device');
    expect(init).toMatchObject({ method: 'DELETE', credentials: 'include' });
    expect(JSON.parse(init.body)).toEqual({ token: APNS_PLACEHOLDER, device_id: 'installation-1' });
  });

  // contract-test: direct surface=gui.web assertions=apple-web-interface.bridge.haptics
  it('asks the app for one haptic cue inside the shell and does nothing in a browser', async () => {
    nativeHaptic('accepted');
    expect(postMessage).not.toHaveBeenCalled();

    installShell();
    postMessage.mockResolvedValue({ ok: true });
    nativeHaptic('accepted');
    nativeHaptic();
    expect(postMessage).toHaveBeenNthCalledWith(1, { type: 'haptic', cue: 'accepted' });
    expect(postMessage).toHaveBeenNthCalledWith(2, { type: 'haptic', cue: 'tap' });

    // A refused bridge call never throws into the user's action.
    postMessage.mockRejectedValueOnce(new Error('invalid-cue'));
    expect(() => nativeHaptic('error')).not.toThrow();
    await Promise.resolve();
  });
});
