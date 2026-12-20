// frontend/packages/ui/src/services/nativeAppShell.ts
/**
 * @file nativeAppShell.ts
 * @description The web side of the Apple app's web interface (TASK-4146): the
 * web app running full screen inside the app's WKWebView.
 *
 * The native side (apple/OpenMates/Sources/Features/WebShell/WebShellBridge.swift)
 * marks the page with `window.__openmatesNativeShell` before any script runs and
 * answers `window.webkit.messageHandlers.openmatesNative.postMessage({type})`
 * with a promise. Only the app's own origin in the main frame is answered.
 *
 * The bridge never carries keys, chat content or session credentials. It gives
 * the web app the APNs token, the installation id and the notification preview
 * public key; this web app then registers the device with its own session, so
 * every account and permission check stays the server's.
 *
 * Design: docs/architecture/apple/web-interface-shell.md
 * Specification: specifications/features/apple-web-interface/specification.yml
 * Assertions: apple-web-interface.push.web-registers-device,
 *   apple-web-interface.push.logout-unregisters, apple-web-interface.storage.persistent
 */

import { getApiEndpoint } from "../config/api";

const browser = typeof window !== "undefined";

interface NativeShellMarker {
  platform: string;
  bridgeVersion: number;
}

interface WebKitBridge {
  postMessage(message: Record<string, unknown>): Promise<unknown>;
}

declare global {
  interface Window {
    __openmatesNativeShell?: NativeShellMarker;
    webkit?: { messageHandlers?: Record<string, WebKitBridge | undefined> };
  }
}

export type NativePushPermission = "default" | "granted" | "denied";

export interface NativePushRegistration {
  permission: NativePushPermission;
  token?: string;
  device_id: string;
  environment: string;
  encryption_version: string;
  platform: string;
  notification_public_key?: string;
}

const REGISTER_DEVICE_PATH = "/v1/notifications/register-device";
const UNREGISTER_DEVICE_PATH = "/v1/notifications/unregister-device";

/** True when this page runs inside the OpenMates Apple app's web interface. */
export function isNativeAppShell(): boolean {
  return (
    browser &&
    !!window.__openmatesNativeShell &&
    !!window.webkit?.messageHandlers?.openmatesNative
  );
}

async function call<T>(type: string, payload: Record<string, unknown> = {}): Promise<T> {
  const handler = window.webkit?.messageHandlers?.openmatesNative;
  if (!handler) throw new Error("Native app bridge unavailable");
  return (await handler.postMessage({ type, ...payload })) as T;
}

/**
 * Asks the app for its push registration, optionally showing the system
 * permission prompt first.
 */
export async function nativePushRegistration(prompt: boolean): Promise<NativePushRegistration> {
  return call<NativePushRegistration>("push.registration", { prompt });
}

/**
 * Registers this app installation for push with the signed-in web session.
 * Returns the permission state; throws when the server refuses.
 */
export async function registerNativeShellPush(prompt: boolean): Promise<NativePushPermission> {
  const registration = await nativePushRegistration(prompt);
  if (registration.permission !== "granted" || !registration.token) {
    return registration.permission;
  }
  const body: Record<string, unknown> = {
    token: registration.token,
    platform: registration.platform,
    environment: registration.environment,
    encryption_version: registration.encryption_version,
    device_id: registration.device_id,
    alerts_enabled: true,
    // What a preview may show is the account's choice, applied by the server
    // before sealing; the device can always open sealed previews.
    preview_enabled: true,
  };
  if (registration.notification_public_key) {
    body.notification_public_key = registration.notification_public_key;
  }
  const response = await fetch(getApiEndpoint(REGISTER_DEVICE_PATH), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`Device registration failed (${response.status})`);
  }
  return "granted";
}

/**
 * Removes this installation's push target before logout, while the session
 * cookie still exists, so a signed-out phone stops receiving this account's
 * notifications. No-op outside the app.
 */
export async function unregisterNativeShellPush(): Promise<void> {
  if (!isNativeAppShell()) return;
  const registration = await nativePushRegistration(false);
  if (!registration.token) return;
  const response = await fetch(getApiEndpoint(UNREGISTER_DEVICE_PATH), {
    method: "DELETE",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: registration.token, device_id: registration.device_id }),
  });
  if (!response.ok) {
    throw new Error(`Device unregistration failed (${response.status})`);
  }
}

/** Haptic cues the Apple app plays (same as its native interface). */
export type NativeHapticCue = "tap" | "accepted" | "notification" | "error";

/**
 * One subtle haptic for a user action (send, record start/stop, file added,
 * call start, confirmations). WKWebView has no vibration API, so inside the
 * Apple app's web interface the app plays it; elsewhere this does nothing.
 * Fire and forget: a haptic never blocks or fails the action.
 */
export function nativeHaptic(cue: NativeHapticCue = "tap"): void {
  if (!isNativeAppShell()) return;
  call("haptic", { cue }).catch(() => {
    console.warn("[NativeAppShell] haptic not played");
  });
}

/**
 * Tells the app whether the web app's files are kept on the device (the app
 * shell service worker), so the next launch loads through it instead of the
 * app's kept start document (TASK-6546). Fire and forget.
 */
export function reportNativeAppShellKept(kept: boolean): void {
  if (!isNativeAppShell()) return;
  call("appShell", { kept }).catch(() => {
    console.warn("[NativeAppShell] app shell state not reported");
  });
}

let chatVisibleReported = false;

/**
 * Tells the app once per page load that the first chat's messages are on
 * screen, so the app logs launch-to-chat time (TASK-6546). Timing only.
 */
export function reportNativeChatVisible(): void {
  if (chatVisibleReported || !isNativeAppShell()) return;
  chatVisibleReported = true;
  call("chatVisible").catch(() => {
    console.warn("[NativeAppShell] chat visible signal failed");
  });
}

let started = false;

/**
 * Starts the shell integration once at app boot: tells the app the page is
 * ready (cold start timing, pending notification taps), mirrors the theme for
 * the status bar and asks for persistent storage so offline chats are kept.
 */
export function startNativeAppShell(): void {
  if (started || !isNativeAppShell()) return;
  started = true;
  call("ready").catch((error: unknown) => {
    console.warn("[NativeAppShell] ready signal failed:", error);
  });
  const reportTheme = () => {
    const dark = document.documentElement.getAttribute("data-theme") === "dark";
    call("theme", { dark }).catch((error: unknown) => {
      console.warn("[NativeAppShell] theme signal failed:", error);
    });
  };
  reportTheme();
  new MutationObserver(reportTheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  if (navigator.storage?.persist) {
    navigator.storage.persist().catch(() => {
      console.warn("[NativeAppShell] durable storage was not granted");
    });
  }
}
