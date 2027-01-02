// frontend/packages/ui/src/stores/notificationStore.ts
/**
 * @file notificationStore.ts
 * @description Svelte store for managing and displaying global notifications (toasts/alerts).
 *
 * Notification Types:
 * - info: General informational notifications
 * - success: Success confirmations
 * - warning: Warning alerts
 * - error: Error messages
 * - auto_logout: User session expiration warnings
 * - connection: Server connection status
 * - software_update: Available software updates
 * - chat_message: New chat message notifications (with reply input)
 */
import { playEventCue, type EventCue } from "../services/eventSounds";
import { writable } from "svelte/store";
import { convertMentionSyntaxToDisplayName } from "../utils/mentionDisplay";

/**
 * Notification types supported by the system
 * - Basic types: info, success, warning, error
 * - System types: auto_logout, connection, software_update
 * - Chat types: chat_message (with embedded reply input)
 */
export type NotificationType =
  | "info"
  | "success"
  | "warning"
  | "error"
  | "auto_logout"
  | "connection"
  | "software_update"
  | "chat_message"
  | "backup_reminder";

/**
 * Notification interface
 * Extended to support the new notification design with:
 * - title: Header text (e.g., "Auto logout", "Can't connect to server")
 * - message: Primary message (highlighted in primary color)
 * - messageSecondary: Secondary message (in bold font color)
 * - chatId: For chat_message notifications, the chat ID to reply to
 * - avatarUrl: For chat_message notifications, the avatar image URL
 * - onAction: Optional callback for an action button (e.g., "Tap to reconnect")
 * - actionLabel: Label text for the action button
 * - onSecondaryAction/actionSecondaryLabel: Optional rejection/secondary action
 * - isProcessing: Shows an indeterminate activity bar for background work
 */
export interface Notification {
  id: string;
  type: NotificationType;
  count?: number; // Total triggers represented by this active card; omitted means one.
  title?: string; // Header title text
  message: string; // Primary message (displayed in primary color)
  messageSecondary?: string; // Secondary message (displayed in bold)
  duration?: number; // Duration in ms, if undefined, notification is persistent until dismissed
  dismissible?: boolean; // Whether the notification can be dismissed by the user
  keepOnAction?: boolean; // Keep asynchronous actions visible until their owner completes.
  actionsDisabled?: boolean; // Prevent duplicate actions while background work is pending.
  messageLink?: { href: string; label: string }; // Optional plain-text reference link.
  isProcessing?: boolean; // Whether background work is actively running with no known finish time
  isExiting?: boolean; // Internal UI lifecycle state while the exit animation completes

  // Action button support (e.g., "Tap to reconnect" on connection notifications)
  onAction?: () => void; // Callback when action button is clicked
  actionLabel?: string; // Label text for the action button
  onSecondaryAction?: () => void; // Callback when secondary action button is clicked
  secondaryActionLabel?: string; // Label text for the secondary action button

  // Chat message notification specific fields
  chatId?: string; // The chat ID for reply functionality
  chatTitle?: string; // The chat title to display
  avatarUrl?: string; // Avatar image URL for chat message notifications
  category?: string; // Mate category for profile image (e.g., 'software_development')
  dedupeKey?: string; // Prevents repeated copies of the same active toast
  dedupeKeys?: string[]; // Every explicit key folded into this card; it leaves when all are removed.
}

/**
 * Options for creating a notification
 */
export interface NotificationOptions {
  title?: string;
  message: string;
  messageSecondary?: string;
  duration?: number;
  dismissible?: boolean;
  keepOnAction?: boolean; // Keep asynchronous actions visible until their owner completes.
  actionsDisabled?: boolean; // Prevent duplicate actions while background work is pending.
  messageLink?: { href: string; label: string }; // Optional plain-text reference link.
  isProcessing?: boolean;
  onAction?: () => void; // Optional callback for action button
  actionLabel?: string; // Label text for the action button
  onSecondaryAction?: () => void;
  secondaryActionLabel?: string;
  chatId?: string;
  chatTitle?: string;
  avatarUrl?: string;
  category?: string;
  dedupeKey?: string;
}

export interface NotificationState {
  notifications: Notification[];
}

/** Only these kinds make a sound; confirmations and connection state stay quiet. */
const NOTIFICATION_CUES: Partial<Record<NotificationType, EventCue>> = {
  error: "error",
  warning: "notification",
  auto_logout: "notification",
  chat_message: "notification",
  backup_reminder: "notification",
};

const initialState: NotificationState = {
  notifications: [],
};

const { subscribe, update } = writable<NotificationState>(initialState);

export const SECURITY_REMINDER_NOTIFICATION_DEDUPE_KEY = "security-reminder";
export const SECURITY_REMINDER_NOTIFICATION_DURATION_MS = 7000;
export const NOTIFICATION_OUTRO_DURATION_MS = 280;
const REDUCED_MOTION_OUTRO_DURATION_MS = 1;

let notificationIdCounter = 0;

// Track auto-dismiss timeouts so they can be paused/cancelled per notification
const autoDismissTimers = new Map<string, ReturnType<typeof setTimeout>>();
const exitRemovalTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * One active card per visible notification: the same explicit key, or the same
 * type and visible text, always count as another trigger of that card. Keys
 * and callbacks never split identical text into several cards; the first
 * trigger keeps its actions and destination.
 */
function isDuplicateNotification(existing: Notification, incoming: Notification): boolean {
  if (existing.isExiting) return false;
  // Explicit keys retain their source-owned grouping, including across text updates.
  if (incoming.dedupeKey && existing.dedupeKeys?.includes(incoming.dedupeKey)) return true;

  return existing.type === incoming.type
    && existing.title === incoming.title
    && existing.message === incoming.message
    && existing.messageSecondary === incoming.messageSecondary
    && existing.messageLink?.href === incoming.messageLink?.href
    && existing.messageLink?.label === incoming.messageLink?.label
    && existing.chatTitle === incoming.chatTitle
    && existing.avatarUrl === incoming.avatarUrl
    && existing.category === incoming.category
    && existing.actionLabel === incoming.actionLabel
    && existing.secondaryActionLabel === incoming.secondaryActionLabel
    && Boolean(existing.isProcessing) === Boolean(incoming.isProcessing);
}

/** Count one more trigger; a trigger that must stay until closed keeps the card open. */
function mergeDuplicate(existing: Notification, incoming: Notification): Notification {
  const keys = existing.dedupeKeys ?? [];
  const persistent = !incoming.duration && Boolean(existing.duration);
  return {
    ...existing,
    count: (existing.count ?? 1) + 1,
    ...(incoming.dedupeKey && !keys.includes(incoming.dedupeKey)
      ? { dedupeKeys: [...keys, incoming.dedupeKey], dedupeKey: existing.dedupeKey ?? incoming.dedupeKey }
      : {}),
    ...(persistent ? { duration: 0 } : {}),
  };
}

function getNotificationOutroDuration(): number {
  if (typeof window === "undefined") return NOTIFICATION_OUTRO_DURATION_MS;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ? REDUCED_MOTION_OUTRO_DURATION_MS
    : NOTIFICATION_OUTRO_DURATION_MS;
}

const PENDING_HEADLINE_MS = 30_000;
/** Texts whose notices make no sound at present, one entry per caller. */
const mutedTexts = new Set<readonly string[]>();

const pendingHeadlines = new Map<string, { headline: string; expires: number }>();

function takePendingHeadline(chatId: string): string | undefined {
  const pending = pendingHeadlines.get(chatId);
  pendingHeadlines.delete(chatId);
  return pending && pending.expires > Date.now() ? pending.headline : undefined;
}

export const notificationStore = {
  subscribe,

  /**
   * Notices with one of these texts come without sound and vibration until the
   * returned function is called. For a caller that deals with the reason itself.
   */
  muteSoundFor: (texts: readonly string[]): (() => void) => {
    const entry = [...texts];
    mutedTexts.add(entry);
    return () => void mutedTexts.delete(entry);
  },

  /**
   * Add a notification with full options support
   */
  addNotification: (
    type: NotificationType,
    message: string,
    duration: number = 5000,
    dismissible: boolean = true,
  ): string => notificationStore.addNotificationWithOptions(type, {
      message,
      duration,
      dismissible,
    }),

  /**
   * Add a notification with extended options (new design support)
   */
  addNotificationWithOptions: (
    type: NotificationType,
    options: NotificationOptions,
  ): string => {
    const id = `notification-${notificationIdCounter++}`;
    const newNotification: Notification = {
      id,
      type,
      ...options,
      count: 1,
      duration: options.duration ?? 5000,
      dismissible: options.dismissible ?? true,
      ...(options.dedupeKey ? { dedupeKeys: [options.dedupeKey] } : {}),
    };

    let existingId: string | undefined;
    update((state) => {
      const existing = state.notifications.find((notification) =>
        isDuplicateNotification(notification, newNotification),
      );
      if (existing) {
        existingId = existing.id;
        const merged = mergeDuplicate(existing, newNotification);
        if (merged.duration === 0 && existing.duration) {
          const timer = autoDismissTimers.get(existing.id);
          if (timer) clearTimeout(timer);
          autoDismissTimers.delete(existing.id);
        }
        return {
          notifications: state.notifications.map((notification) =>
            notification.id === existing.id ? merged : notification,
          ),
        };
      }

      return {
        notifications: [...state.notifications, newNotification],
      };
    });

    if (existingId) return existingId;

    const cue = NOTIFICATION_CUES[type];
    const muted = [...mutedTexts].some((texts) => texts.includes(newNotification.message));
    if (cue && !muted) playEventCue(cue);

    if (newNotification.duration) {
      const timer = setTimeout(() => {
        notificationStore.removeNotification(id);
      }, newNotification.duration);
      autoDismissTimers.set(id, timer);
    }
    return id;
  },

  /**
   * Update an existing notification's properties in-place.
   * Useful for changing message text, action button, etc. without dismiss/re-add flicker.
   */
  updateNotification: (id: string, changes: Partial<NotificationOptions>) => {
    update((state) => {
      return {
        notifications: state.notifications.map((n) =>
          n.id === id ? { ...n, ...changes } : n,
        ),
      };
    });
  },

  /**
   * Cancel the auto-dismiss timer for a notification (e.g., when user clicks/taps).
   * The notification will remain visible until explicitly dismissed.
   */
  cancelAutoDismiss: (id: string) => {
    const timer = autoDismissTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      autoDismissTimers.delete(id);
    }
  },

  removeNotification: (id: string) => {
    // Clean up any pending auto-dismiss timer
    const timer = autoDismissTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      autoDismissTimers.delete(id);
    }
    let shouldScheduleRemoval = false;
    update((state) => {
      const notification = state.notifications.find((item) => item.id === id);
      if (!notification || notification.isExiting) return state;
      shouldScheduleRemoval = true;
      if (notification.type === "chat_message") {
        // Which caller dismissed a chat notice (code locations only, never content).
        console.info("[Notifications] Chat notice dismissed", {
          chatID: notification.chatId,
          caller: (new Error().stack ?? "").split("\n").slice(2, 5).map((line) => line.trim().replace(/\(?https?:\/\/[^/]+/, "(")).join(" | "),
        });
      }
      return {
        notifications: state.notifications.map((item) =>
          item.id === id ? { ...item, isExiting: true } : item,
        ),
      };
    });
    if (!shouldScheduleRemoval) return;

    const exitTimer = setTimeout(() => {
      exitRemovalTimers.delete(id);
      update((state) => ({
        notifications: state.notifications.filter((item) => item.id !== id),
      }));
    }, getNotificationOutroDuration());
    exitRemovalTimers.set(id, exitTimer);
  },

  /**
   * Resolve one explicit key. A card that also stands for other keys stays
   * until its last key is resolved.
   */
  removeNotificationsByDedupeKey: (dedupeKey: string) => {
    update((state) => {
      const holders = state.notifications.filter((notification) =>
        notification.dedupeKeys?.includes(dedupeKey));
      const removedIds = holders
        .filter((notification) => notification.dedupeKeys!.length === 1)
        .map((notification) => notification.id);
      for (const id of removedIds) {
        const timer = autoDismissTimers.get(id);
        if (timer) {
          clearTimeout(timer);
          autoDismissTimers.delete(id);
        }
        const exitTimer = exitRemovalTimers.get(id);
        if (exitTimer) {
          clearTimeout(exitTimer);
          exitRemovalTimers.delete(id);
        }
      }
      return {
        notifications: state.notifications
          .filter((notification) => !removedIds.includes(notification.id))
          .map((notification) => {
            if (!notification.dedupeKeys?.includes(dedupeKey)) return notification;
            const dedupeKeys = notification.dedupeKeys.filter((key) => key !== dedupeKey);
            return { ...notification, dedupeKeys, dedupeKey: dedupeKeys[0] };
          }),
      };
    });
  },

  clearAllNotifications: () => {
    // Clean up all auto-dismiss timers
    autoDismissTimers.forEach((timer) => clearTimeout(timer));
    autoDismissTimers.clear();
    exitRemovalTimers.forEach((timer) => clearTimeout(timer));
    exitRemovalTimers.clear();
    update(() => {
      return {
        notifications: [],
      };
    });
  },

  // Basic convenience methods (legacy API)
  info: (message: string, duration?: number, dismissible?: boolean, dedupeKey?: string) =>
    notificationStore.addNotificationWithOptions("info", {
      message,
      duration,
      dismissible,
      dedupeKey,
    }),
  success: (message: string, duration?: number, dismissible?: boolean, dedupeKey?: string) =>
    notificationStore.addNotificationWithOptions("success", {
      message,
      duration,
      dismissible,
      dedupeKey,
    }),
  warning: (message: string, duration?: number, dismissible?: boolean, dedupeKey?: string) =>
    notificationStore.addNotificationWithOptions("warning", {
      message,
      duration: duration ?? 7000,
      dismissible,
      dedupeKey,
    }),
  error: (message: string, duration?: number, dismissible?: boolean, dedupeKey?: string) =>
    notificationStore.addNotificationWithOptions("error", {
      message,
      duration: duration ?? 10000,
      dismissible: dismissible ?? true,
      dedupeKey,
    }),

  // Extended notification methods (new design)

  /**
   * Show auto-logout notification
   * @param message Primary message (e.g., "Enable 'Stay logged in' during login to prevent this.")
   * @param messageSecondary Secondary message (optional)
   * @param duration Duration in ms (default 7000)
   * @param title Custom title (default "You have been logged out")
   * @param options Optional action button configuration
   */
  autoLogout: (
    message: string,
    messageSecondary?: string,
    duration?: number,
    title?: string,
    options?: {
      onAction?: () => void;
      actionLabel?: string;
    },
  ) =>
    notificationStore.addNotificationWithOptions("auto_logout", {
      title: title ?? "You have been logged out",
      message,
      messageSecondary,
      duration: duration ?? 7000,
      onAction: options?.onAction,
      actionLabel: options?.actionLabel,
    }),

  /**
   * Show connection status notification
   * @param message Primary message (e.g., "Trying to reconnect for 30 seconds.")
   * @param messageSecondary Secondary message (e.g., "Else Offline Mode will be activated.")
   */
  connection: (message: string, messageSecondary?: string, duration?: number) =>
    notificationStore.addNotificationWithOptions("connection", {
      title: "Can't connect to server.",
      message,
      messageSecondary,
      duration: duration ?? 0, // Persistent until connection restored
      dismissible: true,
    }),

  /**
   * Show software update notification
   * @param message Primary message (e.g., "A new version is available.")
   * @param options Optional overrides for secondary message, duration, action button, etc.
   */
  softwareUpdate: (
    message: string,
    options?: {
      messageSecondary?: string;
      duration?: number;
      onAction?: () => void;
      actionLabel?: string;
      dismissible?: boolean;
    },
  ) =>
    notificationStore.addNotificationWithOptions("software_update", {
      title: "Software update available",
      message,
      messageSecondary: options?.messageSecondary,
      duration: options?.duration ?? 0, // Persistent by default for update notifications
      dismissible: options?.dismissible ?? true,
      onAction: options?.onAction,
      actionLabel: options?.actionLabel,
    }),

  /**
   * Show a persistent backup reminder notification with an "Export now" action button.
   * Dismissing the notification should also update backup_reminder_dismissed_at server-side
   * (handled by the caller via the onAction / dismiss callback).
   *
   * @param message Primary message (e.g. "Your last backup was 31 days ago.")
   * @param onExport Callback invoked when user clicks "Export now" — should open export settings
   * @param onDismiss Callback invoked when user dismisses — should update backup_reminder_dismissed_at
   */
  backupReminder: (
    message: string,
    onExport: () => void,
    _onDismiss?: () => void,
  ) =>
    notificationStore.addNotificationWithOptions("backup_reminder", {
      title: "Back up your data",
      message,
      duration: 0, // Persistent — user must explicitly dismiss or act
      dismissible: true,
      onAction: onExport,
      actionLabel: "Export now",
      // onDismiss is not a built-in Notification field, but the caller wraps removeNotification
    }),

  /**
   * Show chat message notification for background chats
   * @param chatId The chat ID for reply functionality
   * @param chatTitle The chat title to display
   * @param message The message preview text
   * @param avatarUrl Optional avatar URL
   */
  chatMessage: (
    chatId: string,
    chatTitle: string,
    message: string,
    avatarUrl?: string,
    category?: string,
  ) =>
    notificationStore.addNotificationWithOptions("chat_message", {
      title: chatTitle,
      // Mention tokens in the preview show their display names, never ids.
      message: takePendingHeadline(chatId) ?? convertMentionSyntaxToDisplayName(message).trim(),
      chatId,
      chatTitle,
      avatarUrl,
      category,
      duration: 10000, // 10 seconds - enough time to read the preview and decide to reply
      dismissible: true,
    }),

  /**
   * Replace the reply excerpt of a chat's live notice with the summary headline
   * ("✅ Added 4 models, 3 tests pass") once post-processing delivers it, and fill in
   * the mate image when the notice was created without a category.
   * The notice is shown at completion, before post-processing finishes, so this
   * updates it in place. Returns false when no live notice exists (nothing is shown).
   */
  applyChatHeadline: (chatId: string, headline: string, category?: string, chatTitle?: string): boolean => {
    let updated = false;
    update((state) => ({
      notifications: state.notifications.map((n) => {
        if (n.type !== "chat_message" || n.chatId !== chatId || n.isExiting) return n;
        updated = true;
        // A notice raised before the chat had its title shows the placeholder; the real title replaces it.
        const title = chatTitle ? { chatTitle, title: chatTitle } : {};
        return { ...n, ...title, message: headline, category: n.avatarUrl ? n.category : (n.category || category) };
      }),
    }));
    // Post-processing can finish before the completion notice is created: keep the
    // headline briefly so that notice starts with it instead of a reply excerpt.
    if (!updated) pendingHeadlines.set(chatId, { headline, expires: Date.now() + PENDING_HEADLINE_MS });
    return updated;
  },
};

// Example Usage:
// import { notificationStore } from './notificationStore';
//
// // Legacy API (still works)
// notificationStore.success('Profile updated successfully!');
// notificationStore.error('Failed to save changes. Please try again.');
//
// // New design API
// notificationStore.autoLogout("Consider activating 'Stay logged in'.", "During login, to remain connected.");
// notificationStore.connection("Trying to reconnect for 30 seconds.", "Else Offline Mode will be activated.");
// notificationStore.softwareUpdate("A new version is available.", { actionLabel: "Refresh now", onAction: () => {} });
// notificationStore.chatMessage("chat-123", "Offline Whisper iOS Integration", "As promised, here the updated code...");
