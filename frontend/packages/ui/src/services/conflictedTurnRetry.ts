/**
 * A question the server refused because this device expected another chat version
 * (`version_conflict`). The server stored nothing for it, so the same message id
 * is sent once more by itself, with the version the server has then. A second
 * refusal is final: the question is shown as not sent, and only the person sends
 * it again. shell-only: bugfix-in-frozen-code send.
 */
import type { Chat } from "../types/chat";
import { refreshRecoveryChatVersion } from "./chatRecoveryVersionRefresh";
import { PreflightRejectionError } from "./preflightAcknowledgement";
import { registerWorkspaceCacheClear } from "./workspaceCacheLifecycle";

const refusals = new Map<string, number>();

export function isVersionConflict(error: unknown): boolean {
  return error instanceof PreflightRejectionError && error.code === "version_conflict";
}

/** Whether this message was refused before and needs the server's own version. */
export function needsServerVersion(messageId: string): boolean {
  return refusals.has(messageId);
}

/** The version to expect now; without a clear answer nothing is sent. */
export async function serverVersionForRetry(chat: Chat): Promise<number> {
  const version = (await refreshRecoveryChatVersion(chat))?.messages_v;
  if (version === undefined) throw new Error("The current chat version could not be read before sending again.");
  return version;
}

export async function endConflictedTurn(messageId: string, steps: {
  isCurrent: () => boolean;
  /** Drops the sealed frame that carries the refused version. */
  dropFrame: () => Promise<void>;
  setStatus: (status: "sending" | "failed") => Promise<void>;
  reconnect: () => void;
}): Promise<void> {
  if (!steps.isCurrent()) return;
  const count = (refusals.get(messageId) ?? 0) + 1;
  refusals.set(messageId, count);
  await steps.dropFrame();
  if (count > 1) return steps.setStatus("failed");
  await steps.setStatus("sending");
  // The ordinary reconnect first fetches what other devices wrote, then resends.
  if (steps.isCurrent()) steps.reconnect();
}

/** The server took the question. */
export function forgetVersionConflict(messageId: string): void {
  refusals.delete(messageId);
}

registerWorkspaceCacheClear(() => refusals.clear());
