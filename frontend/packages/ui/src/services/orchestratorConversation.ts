/**
 * The orchestrator conversation of the timeline: the user's one-time consent and the few chats
 * that fit a sentence (docs/plans/timeline-interface/wire-contract.md, sections 3 and 5).
 *
 * Consent needs both sides. The server stores and enforces the decision; this device also
 * remembers that the user decided HERE, because the device check exists to stop a server from
 * reading chats the user never opened to it. So a "granted" that only the server claims unlocks
 * nothing, and neither does a local mark after the consent was withdrawn elsewhere.
 *
 * Without a local mark nothing here sends, reads or decrypts anything, so every other chat and
 * every account without the timeline behaves as before. Ranking runs in the Rust core.
 */
import { get } from 'svelte/store';
import { runningChatIds } from '../stores/chatActivityStore';
import type { Chat } from '../types/chat';
import { chatDB } from './db';
import { chatMetadataCache } from './chatMetadataCache';
import { consentMark, removeConsentMark, setConsentMark } from './orchestratorConsentMark';
import { isWebSocketConnectionChanged, webSocketService } from './websocketService';
import {
  orchestratorRankChats, type OrchestratorChatCandidate, type OrchestratorChatRecord,
} from './rustCore/crypto/orchestrationOps';

const CONSENT_MESSAGE = 'orchestrator_consent';
const ANSWER_TIMEOUT_MS = 5000;

/** The decision as the server stores it. */
export interface OrchestratorConsent {
  state: 'unknown' | 'granted' | 'declined';
  orchestratorChatId: string | null;
  decidedAt: number | null;
}

const UNDECIDED: OrchestratorConsent = { state: 'unknown', orchestratorChatId: null, decidedAt: null };

/** `null` for "unavailable" and anything else this client does not know. */
function parseConsent(payload: unknown): OrchestratorConsent | null {
  const value = payload as { state?: unknown; orchestrator_chat_id?: unknown; decided_at?: unknown } | null;
  if (value?.state === 'unknown') return UNDECIDED;
  if (value?.state !== 'granted' && value?.state !== 'declined') return null;
  if (typeof value.orchestrator_chat_id !== 'string' || typeof value.decided_at !== 'number') return null;
  return { state: value.state, orchestratorChatId: value.orchestrator_chat_id, decidedAt: value.decided_at };
}

/**
 * A grant the user did not give on this device reads as "not decided yet", so they are asked here.
 * It keeps the conversation's id: this device then opens the one conversation instead of starting
 * a second one. The id unlocks nothing, only the user's own yes here does.
 */
function asSeenHere(consent: OrchestratorConsent): OrchestratorConsent {
  return consent.state === 'granted' && consent.orchestratorChatId !== consentMark()
    ? { ...UNDECIDED, orchestratorChatId: consent.orchestratorChatId } : consent;
}

/**
 * One question to the server; `null` when it is off, unavailable or does not answer in time. Answers
 * carry no request id: a decision that is not `mine` answers another question and is passed over.
 */
function askServer(
  type: string, payload: Record<string, unknown>, mine: (consent: OrchestratorConsent) => boolean = () => true,
): Promise<OrchestratorConsent | null> {
  if (!webSocketService.isConnected()) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      webSocketService.off(CONSENT_MESSAGE, onAnswer);
      settle();
    };
    const onAnswer = (answer: unknown) => {
      const consent = parseConsent(answer);
      if (!consent || mine(consent)) finish(() => resolve(consent));
    };
    const timer = setTimeout(() => finish(() => resolve(null)), ANSWER_TIMEOUT_MS);
    webSocketService.on(CONSENT_MESSAGE, onAnswer);
    webSocketService.sendMessage(type, payload).catch((error) => finish(() => reject(error)));
  });
}

/** The stored decision of the signed-in user; `null` while the server part is off for them. */
export async function readOrchestratorConsent(): Promise<OrchestratorConsent | null> {
  const consent = await askServer('orchestrator_consent_get', {});
  return consent && asSeenHere(consent);
}

/** Stores the decision for one conversation; `null` means nothing was stored. */
export async function setOrchestratorConsent(
  decision: 'granted' | 'declined', chatId: string,
): Promise<OrchestratorConsent | null> {
  // Withdrawn here first: it holds on this device even when the server cannot be reached.
  if (decision === 'declined') removeConsentMark();
  const consent = await askServer(
    'orchestrator_consent_set', { decision, orchestrator_chat_id: chatId },
    (stored) => stored.state === decision && stored.orchestratorChatId === chatId,
  );
  if (consent && decision === 'granted') setConsentMark(chatId);
  return consent;
}

/**
 * Reports decisions, also those made on another device. The stored decision is asked for again on
 * every new connection: a page opens before it is connected, and a change made while this device
 * was offline is not sent later. `null`: the server part is off or cannot say, which counts as no.
 * Returns the function that stops it.
 */
export function onOrchestratorConsent(listener: (consent: OrchestratorConsent | null) => void): () => void {
  const handler = (payload: unknown) => {
    const consent = parseConsent(payload);
    listener(consent && asSeenHere(consent));
  };
  const onOpen = () => {
    webSocketService.sendMessage('orchestrator_consent_get', {}).catch((error) => {
      if (isWebSocketConnectionChanged(error)) {
        // The connection was replaced meanwhile; its own 'open' asks again.
        console.warn('[orchestrator] reading the consent was overtaken by a new connection');
        return;
      }
      console.error('[orchestrator] reading the consent after connecting failed', error);
    });
  };
  webSocketService.on(CONSENT_MESSAGE, handler);
  webSocketService.addEventListener('open', onOpen);
  return () => {
    webSocketService.off(CONSENT_MESSAGE, handler);
    webSocketService.removeEventListener('open', onOpen);
  };
}

/** The conversation that may reach other chats right now: allowed on this device AND still granted. */
export async function consentedOrchestratorChatId(): Promise<string | null> {
  const mark = consentMark();
  if (!mark) return null;
  const consent = await askServer('orchestrator_consent_get', {});
  return consent?.state === 'granted' && consent.orchestratorChatId === mark ? mark : null;
}

async function candidate(chat: Chat, running: ReadonlySet<string>): Promise<OrchestratorChatCandidate | null> {
  const metadata = await chatMetadataCache.getDecryptedMetadata(chat);
  if (!metadata?.title) return null;
  // Without stored card details there is no source for an open question or a one-line description.
  const state = running.has(chat.chat_id) ? 'running' : 'done';
  return {
    chat_id: chat.chat_id, title: metadata.title, summary: metadata.summary, state, project_id: null,
    line: null,
    last_activity: Math.floor(chat.last_edited_overall_timestamp ?? 0),
  };
}

/**
 * The chats that fit the message when `chatId` is the consented orchestrator conversation, `{}`
 * for every other chat. Hidden, Team, incognito and sub-chats are never named. The titles are the
 * real ones, for use on this device: whoever sends them replaces private details first. `message`
 * is what the person really said: it only goes to the ranking on this device and into no log. A
 * failure gives no records, so the message is sent as without this feature.
 */
export async function orchestratorRoutingContext(
  chatId: string, message: string,
): Promise<{ orchestrator_chat_records?: OrchestratorChatRecord[] }> {
  if (consentMark() !== chatId) return {};
  try {
    if (await consentedOrchestratorChatId() !== chatId) return {};
    const chats = (await chatDB.getAllChats(undefined, { teamId: null, rootsOnly: true })).filter((chat) =>
      chat.chat_id !== chatId && !chat.is_incognito && !chat.is_hidden && !chat.is_hidden_candidate);
    const running = get(runningChatIds);
    const candidates = (await Promise.all(chats.map((chat) => candidate(chat, running))))
      .filter((entry): entry is OrchestratorChatCandidate => entry !== null);
    const records = await orchestratorRankChats(message, candidates);
    return records.length ? { orchestrator_chat_records: records } : {};
  } catch (error) {
    // The name only: an error's text could repeat the person's words or a title.
    console.error('[Orchestrator] Chat records unavailable', error instanceof Error ? error.name : 'unknown');
    return {};
  }
}
