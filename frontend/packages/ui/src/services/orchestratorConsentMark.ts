/**
 * The mark that the user agreed on this device (see orchestratorConversation.ts). It stands in its
 * own small file, so sign-out can remove it without loading the conversation code.
 */

/** Holds a chat id only. A chat id belongs to one user, so another account never matches it. */
const LOCAL_MARK_KEY = 'openmates_orchestrator_consent_chat';

export function consentMark(): string | null {
  return localStorage.getItem(LOCAL_MARK_KEY);
}

export function setConsentMark(chatId: string): void {
  localStorage.setItem(LOCAL_MARK_KEY, chatId);
}

/** Withdrawn or signed out: whoever signs in next is asked on this device again. */
export function removeConsentMark(): void {
  if (typeof localStorage !== 'undefined') localStorage.removeItem(LOCAL_MARK_KEY);
}
