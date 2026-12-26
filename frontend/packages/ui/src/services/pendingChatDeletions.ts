// frontend/packages/ui/src/services/pendingChatDeletions.ts
// Notes every chat and message the person deleted, before it leaves the device,
// until the server confirms the deletion. A reload, a closed tab or a missing
// connection in between cannot lose it: it is sent again at the next connection.
// Signing out keeps what is still open for this account only.
// Spec: architecture.sync (sync.deletion.confirmed-by-the-server).
//
// This uses localStorage for persistence because:
// 1. It survives page reloads and browser restarts
// 2. It doesn't require an IndexedDB schema migration
// 3. The data is tiny (just an array of chat ID strings)
//
// The pending deletions set is checked in two places:
// - startPhasedSync(): Filters pending deletes from client_chat_ids so the server
//   doesn't re-send the deleted chat during Phase 2/3
// - storeRecentChats/storeAllChats: Skips chats that are pending deletion so they
//   don't get re-added to IndexedDB even if the server sends them
//
// On reconnect, flushPendingChatDeletions() sends each one again; only the
// server's chat_deleted or message_deleted takes it off the note.

import { get } from "svelte/store";
import { userProfile } from "../stores/userProfile";
import {
  DELETED_MESSAGES_KEY, forgetDeletedChat, forgetDeletedMessage, rememberDeletedChat, rememberDeletedMessage,
} from "./deletedMessages";

const STORAGE_KEY = "openmates_pending_chat_deletions";
const MESSAGES_KEY = "openmates_pending_message_deletions";
/** Whose deletions these are; replaced by a hash once the account signs out. */
const OWNER_KEY = "openmates_pending_deletions_owner";
const SET_ASIDE_KEY = "openmates_pending_deletions_set_aside";

export interface PendingMessageDeletion {
  chat_id: string;
  message_id: string;
  embed_ids: string[];
}
/** `at`: when the account signed out here. Under a hash of the account, or `id:<account>` until that is made. */
type SetAside = Record<string, { at: number; chats: string[]; messages: PendingMessageDeletion[] }>;
/** After this time without a sign-in what was set aside is given up. */
const SET_ASIDE_MS = 30 * 24 * 60 * 60 * 1000;

function readJson<T>(key: string, empty: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? empty;
  } catch {
    return empty;
  }
}

const PLAIN = "id:";

/** Before anything of the signed-in account is noted: what another account left open stays that account's. */
function noteOwner(userId: string): void {
  const owner = localStorage.getItem(OWNER_KEY);
  if (owner && owner !== userId) moveAside(PLAIN + owner);
  localStorage.setItem(OWNER_KEY, userId);
}

function joinSetAside(all: SetAside, key: string, entry: SetAside[string]): void {
  const before = all[key] ?? { at: 0, chats: [], messages: [] };
  const ids = new Set(entry.messages.map((message) => message.message_id));
  all[key] = {
    at: Math.max(before.at, entry.at),
    chats: [...new Set([...before.chats, ...entry.chats])],
    messages: [...before.messages.filter((message) => !ids.has(message.message_id)), ...entry.messages],
  };
}

function moveAside(key: string): void {
  if (hasPendingDeletions()) {
    const setAside = readJson<SetAside>(SET_ASIDE_KEY, {});
    joinSetAside(setAside, key, { at: Date.now(), chats: getPendingChatDeletions(), messages: getPendingMessageDeletions() });
    writeSetAside(setAside);
  }
  for (const entry of [STORAGE_KEY, MESSAGES_KEY, OWNER_KEY, DELETED_MESSAGES_KEY]) localStorage.removeItem(entry);
}

/**
 * Get all chat IDs that are pending server deletion.
 * Returns an empty array if none are pending.
 */
export function getPendingChatDeletions(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed;
  } catch {
    return [];
  }
}

/**
 * Get pending deletions as a Set for fast lookups.
 * Used by phased sync handlers to check if a chat should be skipped.
 */
export function getPendingChatDeletionsSet(): Set<string> {
  return new Set(getPendingChatDeletions());
}

/**
 * Add a chat ID to the pending deletions set.
 * Called before a chat is deleted from IndexedDB. A guest has no server to tell.
 */
export function addPendingChatDeletion(chatId: string): void {
  try {
    const userId = get(userProfile).user_id;
    if (!userId) return;
    noteOwner(userId);
    rememberDeletedChat(chatId);
    const current = getPendingChatDeletions();
    if (!current.includes(chatId)) {
      current.push(chatId);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
      console.debug(
        `[PendingChatDeletions] Queued chat ${chatId} for server deletion on reconnect. Total pending: ${current.length}`,
      );
    }
  } catch (error) {
    console.error(
      `[PendingChatDeletions] Failed to queue chat ${chatId}:`,
      error,
    );
  }
}

/**
 * Remove a chat ID from the pending deletions set.
 * Called when the server confirmed the deletion.
 */
export function removePendingChatDeletion(chatId: string): void {
  try {
    const current = getPendingChatDeletions();
    const updated = current.filter((id) => id !== chatId);
    if (updated.length === 0) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
    }
    console.debug(
      `[PendingChatDeletions] Removed chat ${chatId} from pending deletions. Remaining: ${updated.length}`,
    );
  } catch (error) {
    console.error(
      `[PendingChatDeletions] Failed to remove chat ${chatId}:`,
      error,
    );
  }
}

/** Messages whose deletion the server has not confirmed yet. */
export function getPendingMessageDeletions(): PendingMessageDeletion[] {
  const stored = readJson<unknown>(MESSAGES_KEY, []);
  return Array.isArray(stored) ? (stored as PendingMessageDeletion[]) : [];
}

function writeMessages(entries: PendingMessageDeletion[]): void {
  if (entries.length === 0) localStorage.removeItem(MESSAGES_KEY);
  else localStorage.setItem(MESSAGES_KEY, JSON.stringify(entries));
}

/** Call it before the message leaves the device. A guest has no server to tell. */
export function addPendingMessageDeletion(chatId: string, messageId: string, embedIds: string[] = []): void {
  const userId = get(userProfile).user_id;
  if (!userId) return;
  noteOwner(userId);
  const entries = getPendingMessageDeletions();
  const known = entries.find((entry) => entry.message_id === messageId);
  const embed_ids = [...new Set([...(known?.embed_ids ?? []), ...embedIds])];
  writeMessages([
    ...entries.filter((entry) => entry !== known),
    { chat_id: chatId, message_id: messageId, embed_ids },
  ]);
  rememberDeletedMessage(messageId);
}

/** The server confirmed it. */
export function removePendingMessageDeletion(messageId: string): void {
  const entries = getPendingMessageDeletions();
  const open = entries.filter((entry) => entry.message_id !== messageId);
  if (open.length !== entries.length) writeMessages(open);
}

export function hasPendingDeletions(): boolean {
  return getPendingChatDeletions().length > 0 || getPendingMessageDeletions().length > 0;
}

/**
 * The server answered that this account may not delete there. Nothing was deleted,
 * so nothing stays hidden here either. Any other error keeps the note for a retry.
 */
export function takeBackRefusedDeletion(payload: unknown): void {
  const { message, chat_id } = (payload ?? {}) as { message?: unknown; chat_id?: unknown };
  if (typeof chat_id !== "string") return;
  if (message === "You do not have permission to delete this chat.") {
    if (getPendingChatDeletions().includes(chat_id)) removePendingChatDeletion(chat_id);
    forgetDeletedChat(chat_id);
  } else if (message === "You do not have permission to delete messages in this chat.") {
    for (const entry of getPendingMessageDeletions().filter((open) => open.chat_id === chat_id)) {
      removePendingMessageDeletion(entry.message_id);
      forgetDeletedMessage(entry.message_id);
    }
  }
}

async function accountKey(userId: string): Promise<string> {
  const { computeSHA256 } = await import("../message_parsing/utils");
  return computeSHA256(userId);
}

function writeSetAside(entries: SetAside): void {
  if (Object.keys(entries).length === 0) localStorage.removeItem(SET_ASIDE_KEY);
  else localStorage.setItem(SET_ASIDE_KEY, JSON.stringify(entries));
}

/**
 * Called on logout. What the server has not confirmed is set aside for this
 * account (random ids only, for 30 days) and sent when it signs in here again; another account
 * never sees or sends it. Which messages were deleted is forgotten.
 */
export async function clearAllPendingChatDeletions(): Promise<void> {
  const owner = localStorage.getItem(OWNER_KEY);
  const key = owner ? await accountKey(owner) : null;
  // Another account signed in meanwhile and noted its own: leave those alone.
  if (localStorage.getItem(OWNER_KEY) !== owner) return;
  if (key) moveAside(key);
  else for (const entry of [STORAGE_KEY, MESSAGES_KEY, DELETED_MESSAGES_KEY]) localStorage.removeItem(entry);
  await hashAccounts();
}

/** No account id stays readable beside what is set aside. */
async function hashAccounts(): Promise<void> {
  const plain = Object.keys(readJson<SetAside>(SET_ASIDE_KEY, {})).filter((key) => key.startsWith(PLAIN));
  const hashed = await Promise.all(plain.map((key) => accountKey(key.slice(PLAIN.length))));
  if (plain.length === 0) return;
  const setAside = readJson<SetAside>(SET_ASIDE_KEY, {});
  plain.forEach((key, index) => {
    if (setAside[key]) joinSetAside(setAside, hashed[index], setAside[key]);
    delete setAside[key];
  });
  writeSetAside(setAside);
}

/** Brings back what this account left open here; what another one left open is set aside first. */
export async function restorePendingDeletions(): Promise<void> {
  const userId = get(userProfile).user_id;
  if (!userId) return;
  if (hasPendingDeletions()) noteOwner(userId);
  if (!localStorage.getItem(SET_ASIDE_KEY)) return;
  await hashAccounts();
  const key = await accountKey(userId);
  if (get(userProfile).user_id !== userId) return;
  const { [key]: mine, ...others } = readJson<SetAside>(SET_ASIDE_KEY, {});
  if (!mine) return;
  for (const chatId of mine.chats) addPendingChatDeletion(chatId);
  for (const entry of mine.messages) addPendingMessageDeletion(entry.chat_id, entry.message_id, entry.embed_ids);
  writeSetAside(others);
}

/** How far this device has read the account's list of deleted messages. */
export const MESSAGE_DELETIONS_CURSOR_KEY = "openmates_message_deletions_cursor";

/** The account is deleted: nothing of it is left to send. */
export function forgetOpenDeletions(): void {
  for (const entry of [STORAGE_KEY, MESSAGES_KEY, OWNER_KEY, DELETED_MESSAGES_KEY, MESSAGE_DELETIONS_CURSOR_KEY]) localStorage.removeItem(entry);
}

/** For the sign-in form: empties the storage, but deletions still to be sent stay. */
export function clearLocalStorageForSignIn(): void {
  const setAside = localStorage.getItem(SET_ASIDE_KEY);
  localStorage.clear();
  if (setAside) localStorage.setItem(SET_ASIDE_KEY, setAside);
}

/** Runs at every start of the app, signed in or not. */
export function giveUpOldDeletions(now = Date.now()): void {
  if (typeof localStorage === "undefined" || !localStorage.getItem(SET_ASIDE_KEY)) return;
  const kept = Object.entries(readJson<SetAside>(SET_ASIDE_KEY, {})).filter(([, entry]) => now - entry.at < SET_ASIDE_MS);
  writeSetAside(Object.fromEntries(kept));
}
giveUpOldDeletions();
