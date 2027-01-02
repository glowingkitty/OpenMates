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
 *   apple-web-interface.push.logout-unregisters, apple-web-interface.storage.persistent,
 *   apple-web-interface.shell.cold-start-timeline, apple-web-interface.shell.content-process-recovery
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
    __openmatesOpenNativeRoute?: (hash: string) => void;
    __openmatesLiveActivityDetails?: (chatIDs: string[], accountID: string) => Promise<Record<string, Record<string, string>>>;
    __openmatesLiveActivityRegistrationChanged?: () => void;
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
  live_activity_supported?: boolean;
  live_activity_start_token?: string;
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

export type AppleServerChoice = "production" | "development" | "custom";
export type AppleServerSelectionError = "invalid_url" | "unreachable" | "not_openmates" | "unavailable";

/**
 * The shell advertises this picker separately from the native bridge.
 * Self-hosted pages have no WebKit bridge or Apple passkey association.
 */
export function appleServerPicker(): { domain: string; activeChoice: AppleServerChoice } | null {
  if (!browser || !navigator.userAgent.includes("OpenMatesServerPicker/1")) return null;
  const domain = window.location.hostname;
  const activeChoice = domain === "openmates.org" ? "production"
    : domain === "app.dev.openmates.org" ? "development" : "custom";
  if (activeChoice !== "custom" && !isNativeAppShell()) return null;
  return { domain, activeChoice };
}

export async function selectNativeServer(
  selection: AppleServerChoice,
  customURL: string,
): Promise<AppleServerSelectionError | null> {
  const picker = appleServerPicker();
  if (!picker) return "unavailable";
  if (isNativeAppShell()) {
    const reply = await call<{ error?: AppleServerSelectionError }>("server.select", {
      selection, ...(selection === "custom" ? { url: customURL } : {}),
    });
    return reply.error ?? null;
  }

  // A custom main frame can request only this navigation, scoped by the
  // shell to its selected origin. WebKit never exposes the native bridge.
  const destination = new URL("openmates://server/select");
  destination.searchParams.set("selection", selection);
  if (selection === "custom") destination.searchParams.set("url", customURL);
  window.location.assign(destination.href);
  return null;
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
  if (registration.live_activity_start_token) void bindLiveActivity(registration);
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

let liveActivityBinding: Promise<void> | null = null;

async function bindLiveActivity(registration: NativePushRegistration): Promise<void> {
  if (liveActivityBinding) return liveActivityBinding;
  liveActivityBinding = (async () => {
    const response = await fetch(getApiEndpoint("/v1/notifications/live-activity/register"), {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceID: registration.device_id,
        startToken: registration.live_activity_start_token,
        environment: registration.environment,
      }),
    });
    if (!response.ok) throw new Error("Live Activity registration rejected");
    await call("liveActivity.bind", await response.json());
  })().catch(() => {
    // Completion notifications remain registered if ActivityKit is unavailable.
    console.warn("[NativeAppShell] Live Activity registration unavailable");
  }).finally(() => { liveActivityBinding = null; });
  return liveActivityBinding;
}

async function liveActivityDetails(chatIDs: string[], accountID: string): Promise<Record<string, Record<string, string>>> {
  const [{ get }, { authStore }, { userProfile }, { chatDB }, { chatMetadataCache }, { getWorkspaceCacheEpoch }] =
    await Promise.all([
      import("svelte/store"), import("../stores/authStore"), import("../stores/userProfile"),
      import("./db"), import("./chatMetadataCache"), import("./workspaceCacheLifecycle"),
    ]);
  const epoch = getWorkspaceCacheEpoch();
  const ownsScope = () => get(authStore).isAuthenticated && get(userProfile).user_id === accountID &&
    getWorkspaceCacheEpoch() === epoch;
  if (!ownsScope()) return {};
  const rows = await Promise.all(chatIDs.slice(0, 3).map(async (id): Promise<readonly [string, Record<string, string>] | null> => {
    const chat = await chatDB.getChat(id);
    if (!ownsScope() || !chat || chat.parent_id || chat.is_hidden || chat.is_hidden_candidate || chat.is_incognito) return null;
    const metadata = await chatMetadataCache.getDecryptedMetadata(chat);
    if (!ownsScope()) return null;
    if (!metadata?.title) return [id, {}] as const;
    return [id, {
      title: Array.from(metadata.title).slice(0, 80).join(""),
      ...(metadata.category ? { category: metadata.category } : {}),
      ...(metadata.icon ? { icon: metadata.icon } : {}),
    }] as const;
  }));
  return ownsScope() ? Object.fromEntries(rows.filter((row) => row !== null)) : {};
}

/**
 * Removes this installation's push target before logout, while the session
 * cookie still exists, so a signed-out phone stops receiving this account's
 * notifications. No-op outside the app.
 */
export async function unregisterNativeShellPush(): Promise<void> {
  if (!isNativeAppShell()) return;
  const registration = await nativePushRegistration(false);
  if (liveActivityBinding) await liveActivityBinding;
  if (registration.live_activity_supported) await call("liveActivity.clear").catch(() => undefined);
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

/**
 * Tells the app the page drew its start screen, so its launch cover (a picture
 * of the last start screen) goes. With `signedIn` and `hasChats` the app keeps
 * a new picture for the next launch. No content leaves the page.
 */
export function reportNativeStartScreen(state: { signedIn: boolean; hasChats: boolean }): void {
  if (!isNativeAppShell()) return;
  call("startScreenShown", state).catch(() => {
    console.warn("[NativeAppShell] start screen signal failed");
  });
}

/** Signed out: the app deletes its kept start screen picture (it shows chat titles). */
export async function reportNativeSignedOut(): Promise<void> {
  if (!isNativeAppShell()) return;
  await call("signedOut");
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

/** The app's own start steps for this launch, as wall-clock epoch milliseconds. */
export interface NativeLaunchTimes {
  /** The tap: the process start, or the app's entry point after an iOS pre-warm. */
  zeroEpochMS?: number;
  prewarmed: boolean;
  steps: Record<string, number>;
}

/**
 * Asks the app when this launch started and when it created the web view and
 * requested the page (TASK-6546 cold start timeline). Timing only.
 */
export async function nativeLaunchTimes(): Promise<NativeLaunchTimes | null> {
  if (!isNativeAppShell()) return null;
  return call<NativeLaunchTimes>("launchTimes");
}

/** A photo from the app's own camera, already downscaled to at most 2560 px, as JPEG. */
export interface NativeCameraPhoto {
  id: string;
  mime: string;
  name: string;
  /** Base64 of the image bytes. */
  data: string;
}

/**
 * True when the app opens the composer's camera itself (bridge version 2 and
 * later). The app keeps the photo until the page confirms it, so a page that
 * iOS reloaded while the camera was open still receives it.
 */
export function nativeCameraAvailable(): boolean {
  return isNativeAppShell() && (window.__openmatesNativeShell?.bridgeVersion ?? 0) >= 2;
}

/** Opens the app's camera; null when the user cancelled. */
export async function nativeCameraCapture(): Promise<NativeCameraPhoto | null> {
  const reply = await call<{ photo?: NativeCameraPhoto; cancelled?: boolean }>("camera.capture");
  return reply.photo ?? null;
}

/** A photo taken before this page started and not yet added to the composer. */
export async function nativePendingCameraPhoto(): Promise<NativeCameraPhoto | null> {
  if (!nativeCameraAvailable()) return null;
  const reply = await call<{ photo?: NativeCameraPhoto }>("camera.pending");
  return reply.photo ?? null;
}

/** Tells the app the photo is in the composer, so it deletes its copy. */
export async function nativeCameraPhotoConsumed(id: string): Promise<void> {
  await call("camera.consumed", { id });
}

/** The photo as a File for the composer's image upload. */
export function nativeCameraPhotoFile(photo: NativeCameraPhoto): File {
  const binary = atob(photo.data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new File([bytes], photo.name, { type: photo.mime });
}

type NativeRouteConsumer = (hash: string) => void | Promise<void>;

let routeConsumer: NativeRouteConsumer | null = null;
let queuedRoute: string | null = null;

function deliverNativeRoute(consumer: NativeRouteConsumer, hash: string): void {
  Promise.resolve(consumer(hash)).catch((error: unknown) => {
    console.warn("[NativeAppShell] notification route failed:", error);
  });
}

/**
 * A notification tap (or other native link) asks the page to open `hash`, e.g.
 * `#chat-id=...&message-id=...`. Works at any point of the start: until the app
 * can navigate, the newest route waits here and opens as soon as it can, so a
 * tap during a cold or cache-first start is never lost and never depends on a
 * `hashchange` event (setting the same hash again fires none).
 */
export function openNativeRoute(hash: string): void {
  if (typeof hash !== "string" || !hash) return;
  const route = hash.startsWith("#") ? hash : `#${hash}`;
  console.info("[NativeAppShell] notification route received", { ready: !!routeConsumer });
  if (routeConsumer) {
    deliverNativeRoute(routeConsumer, route);
  } else {
    queuedRoute = route;
  }
}

/**
 * The page registers the one place that opens a route once it can navigate
 * (session checked); a route queued before that opens now. Returns the
 * unregister function.
 */
export function consumeNativeRoutes(consumer: NativeRouteConsumer): () => void {
  routeConsumer = consumer;
  const pending = queuedRoute;
  queuedRoute = null;
  if (pending) deliverNativeRoute(consumer, pending);
  return () => {
    if (routeConsumer === consumer) routeConsumer = null;
  };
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
  // Before "ready": the app routes pending taps through this as soon as it hears it.
  window.__openmatesOpenNativeRoute = openNativeRoute;
  window.__openmatesLiveActivityDetails = liveActivityDetails;
  void import("./chatSyncService").then(({ chatSyncService }) => {
    chatSyncService.addEventListener("aiTaskInitiated", () => {
      void call("liveActivity.chatStarted").catch(() => undefined);
    });
  });
  window.__openmatesLiveActivityRegistrationChanged = () => {
    void registerNativeShellPush(false).catch(() => {
      console.warn("[NativeAppShell] Push registration refresh unavailable");
    });
  };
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
