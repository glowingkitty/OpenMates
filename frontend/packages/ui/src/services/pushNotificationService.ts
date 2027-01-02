// frontend/packages/ui/src/services/pushNotificationService.ts
/**
 * @file pushNotificationService.ts
 * @description Service for managing Web Push notifications, including permission requests,
 * subscription management, and notification display.
 *
 * This service handles:
 * - Requesting notification permission from the browser
 * - Creating and managing push subscriptions
 * - Sending subscription to the server
 * - Displaying local notifications (for in-app triggers)
 * - Platform-specific handling (iOS PWA, etc.)
 */

import {
  pushNotificationStore,
  type NotificationPermission,
} from "../stores/pushNotificationStore";
import { getApiEndpoint, apiEndpoints } from "../config/api";
import { convertMentionSyntaxToDisplayName } from "../utils/mentionDisplay";
import { authStore } from "../stores/authStore";
import {
  isNativeAppShell,
  nativePushRegistration,
  registerNativeShellPush,
  unregisterNativeShellPush,
} from "./nativeAppShell";

// Browser check for SSR safety
const browser = typeof window !== "undefined";

/**
 * Options for displaying a push notification
 */
export interface PushNotificationOptions {
  /** Notification title */
  title: string;
  /** Notification body text */
  body: string;
  /** Icon URL (defaults to app icon) */
  icon?: string;
  /** Badge URL for mobile */
  badge?: string;
  /** Tag for notification grouping/replacement */
  tag?: string;
  /** Data to pass to click handler */
  data?: Record<string, unknown>;
  /** Whether to require interaction to dismiss */
  requireInteraction?: boolean;
  /** Actions to display (platform dependent) - uses web API NotificationAction type */
  actions?: Array<{ action: string; title: string; icon?: string }>;
}

/**
 * Result of a permission request
 */
export interface PermissionResult {
  /** Whether permission was granted */
  granted: boolean;
  /** The permission state */
  permission: NotificationPermission;
  /** Error message if request failed */
  error?: string;
}

/**
 * Result of a subscription operation
 */
export interface SubscriptionResult {
  /** Whether subscription was successful */
  success: boolean;
  /** The subscription object (if successful) */
  subscription?: PushSubscription;
  /** Error message if subscription failed */
  error?: string;
}

/**
 * Push notification service singleton
 */
class PushNotificationService {
  private serviceWorkerRegistration: ServiceWorkerRegistration | null = null;

  /**
   * Initialize the service
   * Should be called once on app startup
   */
  async initialize(): Promise<void> {
    if (!browser) return;

    if (isNativeAppShell()) {
      await this.initializeNativeShell();
      return;
    }

    // Refresh permission state from browser
    pushNotificationStore.refreshPermission();

    // Register service worker if supported
    if ("serviceWorker" in navigator) {
      try {
        this.serviceWorkerRegistration = await navigator.serviceWorker.ready;
        console.warn(
          "[PushNotificationService] Service worker ready:",
          this.serviceWorkerRegistration,
        );

        if (!this.serviceWorkerRegistration.pushManager) {
          console.debug(
            "[PushNotificationService] PushManager is not available in this browser",
          );
          return;
        }

        // Check for existing subscription
        const subscription =
          await this.serviceWorkerRegistration.pushManager.getSubscription();
        if (subscription) {
          pushNotificationStore.setSubscription(subscription);
          console.warn("[PushNotificationService] Existing subscription found");
        }
      } catch (error) {
        console.error(
          "[PushNotificationService] Service worker registration failed:",
          error,
        );
      }
    }
  }

  /**
   * Inside the Apple app (TASK-4146) the permission is the system's, and this
   * page registers the app installation whenever a session is signed in, so a
   * login in this page enables pushes without a restart.
   */
  private async initializeNativeShell(): Promise<void> {
    const registration = await nativePushRegistration(false);
    pushNotificationStore.setPermission(registration.permission);
    // The iOS Live Activities authorization is independent of notification alerts.
    if (registration.permission !== "granted" && !registration.live_activity_supported) return;
    if (registration.permission === "granted") pushNotificationStore.setEnabled(true);
    let registeredForSession = false;
    authStore.subscribe((state) => {
      if (!state.isAuthenticated) {
        registeredForSession = false;
        return;
      }
      if (registeredForSession) return;
      registeredForSession = true;
      void this.registerNativeShellWithRetry(() => registeredForSession).then((ok) => {
        if (!ok) registeredForSession = false;
      });
    });
  }

  /**
   * A registration sent while sign-in is still settling (the session cookie
   * not yet accepted) is rejected; without a retry the app would miss pushes
   * for the whole session. Tries a few times with a growing delay while the
   * session stays signed in.
   */
  private async registerNativeShellWithRetry(stillSignedIn: () => boolean): Promise<boolean> {
    const delaysMs = [0, 2_000, 5_000, 10_000];
    for (const delay of delaysMs) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      if (!stillSignedIn()) return false;
      try {
        await registerNativeShellPush(false);
        return true;
      } catch (error: unknown) {
        console.warn("[PushNotificationService] App device registration attempt failed:", error);
      }
    }
    console.error("[PushNotificationService] App device registration failed after retries");
    return false;
  }

  /**
   * Check if push notifications are supported on this platform
   */
  isSupported(): boolean {
    if (!browser) return false;
    if (isNativeAppShell()) return true;
    return (
      "Notification" in window &&
      "serviceWorker" in navigator &&
      "PushManager" in window
    );
  }

  /**
   * Check if the app is running as an installed PWA
   */
  isPWA(): boolean {
    if (!browser) return false;
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone ===
        true
    );
  }

  /**
   * Check if the platform is iOS
   */
  isIOS(): boolean {
    if (!browser) return false;
    return (
      /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
    );
  }

  /**
   * Show a confirmation notification immediately after the user grants permission.
   * Uses the direct Notification API (no service worker or VAPID needed) so it
   * always works even before the push subscription is set up.
   */
  async showActivationConfirmation(): Promise<void> {
    if (!browser || !("Notification" in window)) return;
    if (Notification.permission !== "granted") return;

    try {
      // Prefer service worker path (shows badge on mobile) but fall back gracefully
      if (this.serviceWorkerRegistration) {
        await this.serviceWorkerRegistration.showNotification(
          "Push notifications activated",
          {
            body: "You will now receive notifications from OpenMates.",
            icon: "/icons/icon-192x192.png",
            badge: "/icons/badge-72x72.png",
            tag: "push-activated",
          },
        );
      } else {
        new Notification("Push notifications activated", {
          body: "You will now receive notifications from OpenMates.",
          icon: "/icons/icon-192x192.png",
          tag: "push-activated",
        });
      }
      console.warn(
        "[PushNotificationService] Activation confirmation notification shown",
      );
    } catch (error) {
      // Non-critical — log but don't surface to the user
      console.warn(
        "[PushNotificationService] Could not show activation confirmation:",
        error,
      );
    }
  }

  /**
   * Request notification permission from the browser
   * Returns the result of the permission request
   */
  async requestPermission(): Promise<PermissionResult> {
    if (!browser) {
      return { granted: false, permission: "default", error: "Not in browser" };
    }

    if (isNativeAppShell()) {
      try {
        const permission = await registerNativeShellPush(true);
        pushNotificationStore.setPermission(permission);
        if (permission === "granted") pushNotificationStore.setEnabled(true);
        return { granted: permission === "granted", permission };
      } catch (error) {
        console.error("[PushNotificationService] App push registration failed:", error);
        return {
          granted: false,
          permission: "default",
          error: error instanceof Error ? error.message : "Registration failed",
        };
      }
    }

    if (!("Notification" in window)) {
      return {
        granted: false,
        permission: "denied",
        error: "Notifications not supported",
      };
    }

    // Check current permission
    const currentPermission = Notification.permission as NotificationPermission;
    if (currentPermission === "granted") {
      pushNotificationStore.setPermission("granted");
      return { granted: true, permission: "granted" };
    }

    if (currentPermission === "denied") {
      pushNotificationStore.setPermission("denied");
      return {
        granted: false,
        permission: "denied",
        error: "Notifications blocked by user",
      };
    }

    // Request permission
    try {
      const result = await Notification.requestPermission();
      const permission = result as NotificationPermission;
      pushNotificationStore.setPermission(permission);

      if (permission === "granted") {
        // Enable push notifications automatically when permission is granted
        pushNotificationStore.setEnabled(true);
        // Show confirmation notification so the user immediately sees it working
        await this.showActivationConfirmation();
        // Try to subscribe (best-effort — fails gracefully if VAPID not yet configured)
        await this.subscribe();
      }

      return {
        granted: permission === "granted",
        permission,
      };
    } catch (error) {
      console.error(
        "[PushNotificationService] Permission request failed:",
        error,
      );
      return {
        granted: false,
        permission: "default",
        error:
          error instanceof Error ? error.message : "Permission request failed",
      };
    }
  }

  /**
   * Subscribe to push notifications
   * Requires permission to be granted first
   */
  async subscribe(): Promise<SubscriptionResult> {
    if (!browser) {
      return { success: false, error: "Not in browser" };
    }

    if (isNativeAppShell()) {
      try {
        const permission = await registerNativeShellPush(false);
        return permission === "granted"
          ? { success: true }
          : { success: false, error: "Notifications not allowed" };
      } catch (error) {
        console.error("[PushNotificationService] App push registration failed:", error);
        return {
          success: false,
          error: error instanceof Error ? error.message : "Registration failed",
        };
      }
    }

    if (!this.serviceWorkerRegistration) {
      try {
        this.serviceWorkerRegistration = await navigator.serviceWorker.ready;
      } catch {
        return { success: false, error: "Service worker not available" };
      }
    }

    if (!this.serviceWorkerRegistration.pushManager) {
      return {
        success: false,
        error: "Push notifications not supported by this browser",
      };
    }

    try {
      // Check if already subscribed
      let subscription =
        await this.serviceWorkerRegistration.pushManager.getSubscription();

      if (!subscription) {
        // Get VAPID public key from server
        // TODO: Fetch this from the server configuration
        const vapidPublicKey = await this.getVapidPublicKey();

        if (!vapidPublicKey) {
          return { success: false, error: "VAPID public key not available" };
        }

        // Subscribe to push
        subscription =
          await this.serviceWorkerRegistration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: this.urlBase64ToUint8Array(vapidPublicKey),
          });

        // Send subscription to server
        await this.sendSubscriptionToServer(subscription);
      }

      pushNotificationStore.setSubscription(subscription);
      console.warn(
        "[PushNotificationService] Subscribed to push notifications",
      );

      return { success: true, subscription };
    } catch (error) {
      console.error("[PushNotificationService] Subscription failed:", error);
      return {
        success: false,
        error: error instanceof Error ? error.message : "Subscription failed",
      };
    }
  }

  /**
   * Unsubscribe from push notifications
   */
  async unsubscribe(): Promise<boolean> {
    if (!browser) return false;

    if (isNativeAppShell()) {
      try {
        await unregisterNativeShellPush();
        return true;
      } catch (error) {
        console.error("[PushNotificationService] App push unregistration failed:", error);
        return false;
      }
    }

    const state = pushNotificationStore.getState();
    if (!state.subscription) return true;

    try {
      await state.subscription.unsubscribe();
      pushNotificationStore.setSubscription(null);

      // Notify server of unsubscription
      await this.removeSubscriptionFromServer(state.subscription);

      console.warn(
        "[PushNotificationService] Unsubscribed from push notifications",
      );
      return true;
    } catch (error) {
      console.error("[PushNotificationService] Unsubscribe failed:", error);
      return false;
    }
  }

  /**
   * Show a local notification (not from push)
   * Used for in-app notification triggers
   */
  async showNotification(options: PushNotificationOptions): Promise<boolean> {
    if (!browser) return false;

    const state = pushNotificationStore.getState();

    // Check if we have permission
    if (state.permission !== "granted") {
      console.warn(
        "[PushNotificationService] Cannot show notification: permission not granted",
      );
      return false;
    }

    // Check if notifications are enabled
    if (!state.enabled) {
      console.warn(
        "[PushNotificationService] Cannot show notification: notifications disabled",
      );
      return false;
    }

    try {
      // Use service worker to show notification (required for PWA)
      if (this.serviceWorkerRegistration) {
        // Build notification options - actions is supported by Service Worker API
        // but may not be in the base NotificationOptions type
        const notificationOptions: NotificationOptions & {
          actions?: Array<{ action: string; title: string; icon?: string }>;
        } = {
          body: options.body,
          icon: options.icon || "/icons/icon-192x192.png",
          badge: options.badge || "/icons/badge-72x72.png",
          tag: options.tag,
          data: options.data,
          requireInteraction: options.requireInteraction,
        };

        // Add actions if provided (Service Worker API supports this)
        if (options.actions) {
          notificationOptions.actions = options.actions;
        }

        await this.serviceWorkerRegistration.showNotification(
          options.title,
          notificationOptions,
        );
      } else {
        // Fallback to Notification API directly (no actions support)
        new Notification(options.title, {
          body: options.body,
          icon: options.icon || "/icons/icon-192x192.png",
          tag: options.tag,
          data: options.data,
          requireInteraction: options.requireInteraction,
        });
      }

      return true;
    } catch (error) {
      console.error(
        "[PushNotificationService] Failed to show notification:",
        error,
      );
      return false;
    }
  }

  /**
   * Show a notification for a new chat message
   */
  async showChatMessageNotification(
    chatId: string,
    chatTitle: string,
    messagePreview: string,
  ): Promise<boolean> {
    const state = pushNotificationStore.getState();

    // Check if new message notifications are enabled
    if (!state.preferences.newMessages) {
      return false;
    }

    return this.showNotification({
      title: chatTitle,
      // Mention tokens in the preview show their display names, never ids.
      body: convertMentionSyntaxToDisplayName(messagePreview).trim(),
      tag: `chat-${chatId}`,
      data: {
        type: "chat_message",
        chatId,
      },
      requireInteraction: false,
    });
  }

  /**
   * Show a notification for a server event
   */
  async showServerEventNotification(
    title: string,
    message: string,
  ): Promise<boolean> {
    const state = pushNotificationStore.getState();

    // Check if server event notifications are enabled
    if (!state.preferences.serverEvents) {
      return false;
    }

    return this.showNotification({
      title,
      body: message,
      tag: "server-event",
      data: {
        type: "server_event",
      },
      requireInteraction: true,
    });
  }

  /**
   * Show a notification for a software update
   */
  async showSoftwareUpdateNotification(
    version: string,
    message: string,
  ): Promise<boolean> {
    const state = pushNotificationStore.getState();

    // Check if software update notifications are enabled
    if (!state.preferences.softwareUpdates) {
      return false;
    }

    return this.showNotification({
      title: `OpenMates ${version} Available`,
      body: message,
      tag: "software-update",
      data: {
        type: "software_update",
        version,
      },
      requireInteraction: true,
    });
  }

  /**
   * Fetch the VAPID public key from the backend.
   * Returns null if the server hasn't configured VAPID keys yet.
   */
  private async getVapidPublicKey(): Promise<string | null> {
    try {
      const response = await fetch(
        getApiEndpoint(apiEndpoints.push.vapidPublicKey),
        { credentials: "include" },
      );
      if (!response.ok) {
        console.error(
          "[PushNotificationService] VAPID key fetch failed:",
          response.status,
        );
        return null;
      }
      const data = await response.json();
      return (data.vapid_public_key as string) ?? null;
    } catch (error) {
      console.error("[PushNotificationService] VAPID key fetch error:", error);
      return null;
    }
  }

  /**
   * Send a new PushSubscription to the server so it can send push messages.
   */
  private async sendSubscriptionToServer(
    subscription: PushSubscription,
  ): Promise<void> {
    try {
      const response = await fetch(
        getApiEndpoint(apiEndpoints.push.subscribe),
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ subscription: JSON.stringify(subscription) }),
        },
      );
      if (!response.ok) {
        console.error(
          "[PushNotificationService] Subscribe request failed:",
          response.status,
        );
      }
    } catch (error) {
      console.error(
        "[PushNotificationService] Subscribe request error:",
        error,
      );
    }
  }

  /**
   * Notify the server that the user has unsubscribed so it removes the stored subscription.
   */
  private async removeSubscriptionFromServer(
    subscription: PushSubscription,
  ): Promise<void> {
    try {
      const response = await fetch(
        getApiEndpoint(apiEndpoints.push.unsubscribe),
        {
          method: "DELETE",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        },
      );
      if (!response.ok) {
        console.error(
          "[PushNotificationService] Unsubscribe request failed:",
          response.status,
        );
      }
    } catch (error) {
      console.error(
        "[PushNotificationService] Unsubscribe request error:",
        error,
      );
    }
  }

  /**
   * Convert VAPID key from base64 to ArrayBuffer
   * Returns ArrayBuffer to satisfy PushSubscriptionOptionsInit.applicationServerKey type
   */
  private urlBase64ToUint8Array(base64String: string): ArrayBuffer {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding)
      .replace(/-/g, "+")
      .replace(/_/g, "/");

    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);

    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }

    return outputArray.buffer;
  }
}

// Export singleton instance
export const pushNotificationService = new PushNotificationService();
