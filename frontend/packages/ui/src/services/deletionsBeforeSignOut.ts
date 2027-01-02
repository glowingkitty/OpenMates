/**
 * Signing out must not lose a deletion the server has not confirmed yet: it is sent
 * first. If that is not possible the person is told; pendingChatDeletions.ts then
 * keeps it for this account. Costs nothing when no deletion is open.
 * shell-only: bugfix-in-frozen-code message and chat deletion.
 * Spec: architecture.sync (sync.deletion.confirmed-by-the-server).
 */
import { get } from "svelte/store";
import { text } from "../i18n/translations";
import { notificationStore } from "../stores/notificationStore";
import { hasPendingDeletions } from "./pendingChatDeletions";
import { webSocketService } from "./websocketService";

const CONFIRM_MS = 3_000;
const CHECK_MS = 50;

export async function finishDeletionsBeforeSignOut(): Promise<void> {
  if (!hasPendingDeletions()) return;
  if (webSocketService.isConnected()) {
    const { chatSyncService } = await import("./chatSyncService");
    const until = Date.now() + CONFIRM_MS;
    void chatSyncService.flushPendingChatDeletions();
    while (hasPendingDeletions() && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, CHECK_MS));
    }
  }
  if (hasPendingDeletions()) notificationStore.warning(get(text)("notifications.deletion_not_sent"), 10_000);
}
