/**
 * The one conversation with the orchestrator (contract module of area D).
 *
 * "The conversation" is one real main chat of the user: what is typed or dictated while it is
 * open is sent into it through the input area's send path (personal data is replaced first). Until
 * the sorting is live, a call from the timeline brings its own chat (`showCallChat`). A question asked on the timeline is not part of it and gets a chat and a card
 * of its own (`say`). The conversation may start and talk to other chats with today's orchestration
 * rules; its events become "In this answer". Its id is kept on this device only (per user)
 * until the back end gives a synced pointer. Nothing is invented: no answer, no card list,
 * no project switch that did not really happen.
 */
import { get } from 'svelte/store';
import { chatDB } from '@openmates/ui/src/services/db';
import { chatSyncService } from '@openmates/ui/src/services/chatSyncService';
import { fetchAuthenticatedChatMessageWindow } from '@openmates/ui/src/services/authenticatedChatMessageWindow';
import { orchestrationParseEvent } from '@openmates/ui/src/services/rustCore/crypto/orchestrationOps';
import { voiceCallController } from '@openmates/ui/src/services/voiceCall';
import { startLocalAgentChat } from '@openmates/ui/src/services/localAgentChat';
import { userProfile } from '@openmates/ui/src/stores/userProfile';
import { listProjects } from '@openmates/ui/src/services/projectService';
import type { Message } from '@openmates/ui/src/types/chat';
import { nav } from '../core/nav.svelte';
import { routeSaid, routing } from '../data/routing.svelte';
import { NotSentError, sendParts, wordsOnly, type Part } from '../input/composerSend';
import { localAgents } from '../input/localAgents.svelte';
import { signInConfirmed } from '../shell/confirmed';
import { readConsent, sendConsent, watchConsent, type ConsentRecord } from './consentLink';
import { buildItems, type ConversationItem } from './items';
import { conversationOnDevice, rememberSender, stopIfChanged, watchSync } from './ready';
import { sayInCall } from './sayInCall';
import { S } from './strings';

export type { ConversationItem, AnswerCard } from './items';

export type Consent = 'unknown' | 'asked' | 'granted' | 'declined';

export const conversation = $state<{
	consent: Consent;
	/** The back end can store the answer; without it the question cannot be answered. */
	consentAvailable: boolean;
	items: ConversationItem[];
	busy: boolean;
	/** The conversation chat, once there is one. */
	chatId: string | null;
	/** Messages have been read at least once. */
	loaded: boolean;
	/** Last failure, shown in the drawer; never swallowed. */
	error: string | null;
}>({ consent: 'unknown', consentAvailable: false, items: [], busy: false, chatId: null, loaded: false, error: null });

const STORE_PREFIX = 'openmates.timeline.conversation';

function storeKey(): string {
	return `${STORE_PREFIX}.chat.${get(userProfile).user_id ?? 'signed-out'}`;
}

function readStored(): string | null {
	try {
		return localStorage.getItem(storeKey());
	} catch (error) {
		console.error('[timeline/conversation] local storage unavailable', error);
		return null;
	}
}

function writeStored(chatId: string): void {
	try {
		localStorage.setItem(storeKey(), chatId);
	} catch (error) {
		console.error('[timeline/conversation] could not keep the conversation on this device', error);
		conversation.error = S.storageFailed;
	}
}

/** Id of the conversation chat, read synchronously (a call must start inside the tap). */
export function conversationChatId(): string | null {
	if (conversation.chatId) return conversation.chatId;
	const stored = readStored();
	if (stored) conversation.chatId = stored;
	return stored;
}

/** The chat the stored consent belongs to: sentences are sorted only from there. */
let orchestratorChatId: string | null = null;
/** The chat of the newest call that got one of its own, while the drawer shows it. */
let callChatId: string | null = null;

/**
 * A call with a chat of its own: the drawer shows this chat, from its first word on, and what is
 * typed there goes into it. The chat shown before stays as it is, on its own card. The chat of the
 * consent stays known, so neither the consent nor the sorting moves to the call.
 */
export function showCallChat(chatId: string): void {
	if (callChatId === chatId) return;
	callChatId = chatId;
	if (conversation.chatId !== chatId) {
		conversation.chatId = chatId;
		conversation.items = [];
	}
	if (!orchestratorChatId) writeStored(chatId);
	scheduleReload(0);
}

/** The call or the first message created the conversation chat: keep it. */
export function rememberConversationChat(chatId: string): void {
	const previous = conversationChatId();
	if (previous === chatId) return;
	conversation.chatId = chatId;
	writeStored(chatId);
	// The consent belongs to one conversation: a different one asks again.
	if (previous) conversation.consent = 'unknown';
	scheduleReload();
}

// Streaming answers: text that arrived before the message is stored.
const streaming = new Map<string, string>();
const generating = new Set<string>();
/** Orchestration events already seen, so only a new "started" makes a card fresh. */
const seenStarts = new Set<string>();
let firstLoadDone = false;
let started = false;
/** The first look at the stored consent, which may name a conversation from another device. */
let consentRead: Promise<void> = Promise.resolve();
const CONSENT_WAIT_MS = 5_000;
let reloadTimer: ReturnType<typeof setTimeout> | null = null;
let reloading: Promise<void> | null = null;
/** Chats whose messages were asked for on the current connection. */
const requested = new Set<string>();
/** The newest messages the server returns in one window. */
const WINDOW = 30;

function detailChatId(event: Event): string | null {
	const detail = (event as CustomEvent).detail as Record<string, unknown> | undefined;
	if (!detail) return null;
	const direct = detail.chat_id ?? detail.chatId;
	if (typeof direct === 'string') return direct;
	const message = detail.newMessage as { chat_id?: unknown } | undefined;
	return typeof message?.chat_id === 'string' ? message.chat_id : null;
}

function onChunk(event: Event): void {
	const d = (event as CustomEvent).detail as {
		chat_id?: string;
		message_id?: string;
		full_content_so_far?: string;
		is_final_chunk?: boolean;
	};
	if (!d?.message_id || d.chat_id !== conversation.chatId) return;
	if (typeof d.full_content_so_far === 'string') streaming.set(d.message_id, d.full_content_so_far);
	if (d.is_final_chunk) generating.delete(d.message_id);
	else generating.add(d.message_id);
	scheduleReload(60);
}

function onChange(event: Event): void {
	const chatId = detailChatId(event);
	if (!conversation.chatId || (chatId && chatId !== conversation.chatId)) return;
	if (event.type === 'aiTaskEnded') generating.clear();
	scheduleReload();
}

const CHANGE_EVENTS = [
	'chatUpdated',
	'messageStatusChanged',
	'aiTaskEnded',
	'aiTaskInitiated',
	'aiTypingStarted',
	'messageDeleted',
	'syncComplete'
];

/** A new connection may ask again for messages that did not arrive on the last one. */
function onConnected(): void {
	requested.clear();
	scheduleReload();
}

/**
 * The sync brings a chat with none or only the newest of its messages: ask the server for the
 * rest, as an opened chat does (chat/thread.svelte.ts). They are stored on this device, then
 * the conversation is read again.
 */
async function requestMissingMessages(chatId: string): Promise<void> {
	requested.add(chatId);
	try {
		await fetchAuthenticatedChatMessageWindow(chatId, { direction: 'latest', limit: WINDOW });
	} catch (error) {
		// The next connection asks again.
		console.error('[timeline/conversation] asking for the messages failed', error);
		if (conversation.chatId === chatId) conversation.error = S.readFailed;
		return;
	}
	if (conversation.chatId === chatId) scheduleReload(0);
}

/** Starts listening to the conversation chat; idempotent, browser only. */
export function startConversation(): void {
	if (started || typeof window === 'undefined') return;
	started = true;
	watchSync();
	consentRead = connectConsent();
	chatSyncService.addEventListener('aiMessageChunk', onChunk);
	for (const name of CHANGE_EVENTS) chatSyncService.addEventListener(name, onChange);
	chatSyncService.addEventListener('webSocketConnected', onConnected);
	window.addEventListener('localChatListChanged', onChange);
	if (conversationChatId()) scheduleReload(0);
	else conversation.loaded = true;
}

export function scheduleReload(delay = 150): void {
	if (reloadTimer) clearTimeout(reloadTimer);
	reloadTimer = setTimeout(() => {
		reloadTimer = null;
		void reload();
	}, delay);
}

/** `missing`: the conversation has messages, but they are not on this device yet. */
async function readMessages(chatId: string): Promise<{ messages: Message[] | null; missing: boolean }> {
	const chat = await chatDB.getChat(chatId);
	if (!chat) return { messages: null, missing: false };
	const messages = await chatDB.getMessagesForChat(chatId);
	const onServer = chat.messages_v ?? 0;
	const asked = requested.has(chatId);
	if (messages.length < Math.min(onServer, WINDOW) && !asked) void requestMissingMessages(chatId);
	return { messages, missing: messages.length === 0 && onServer > 0 };
}

/** Reads the conversation chat again and rebuilds the items. */
export async function reload(): Promise<void> {
	if (reloading) return reloading;
	const chatId = conversation.chatId;
	if (!chatId) return;
	reloading = (async () => {
		let missing = false;
		try {
			const read = await readMessages(chatId);
			missing = read.missing;
			const { messages } = read;
			if (messages === null) {
				// The chat is not on this device (yet, or it was deleted): show nothing invented.
				conversation.items = [];
				return;
			}
			for (const m of messages) {
				const live = streaming.get(m.message_id);
				if (live !== undefined && (m.content ?? '').length >= live.length) streaming.delete(m.message_id);
			}
			const callState = get(voiceCallController);
			const callRunning = callState.status === 'live' && callState.chatId === chatId;
			const items = await nameSwitches(
				await buildItems(messages, orchestrationParseEvent, streaming, generating, callRunning)
			);
			// Without its messages this was no real first look: older chats must not count as new later.
			if (!missing) noteStartedChats(items);
			if (conversation.chatId === chatId) conversation.items = items;
			if (!missing) conversation.error = null;
		} catch (error) {
			console.error('[timeline/conversation] reading the conversation failed', error);
			conversation.error = S.readFailed;
		} finally {
			// Not "empty" while its messages are still on their way.
			conversation.loaded = !missing;
			reloading = null;
		}
	})();
	return reloading;
}

/** Project names for "Switched to ..."; a project this device does not know is left out. */
async function nameSwitches(items: ConversationItem[]): Promise<ConversationItem[]> {
	if (!items.some((item) => item.kind === 'switch' && item.projectId)) return items;
	const names = new Map((await listProjects()).map((p) => [p.project_id, p.name]));
	return items.flatMap((item) => {
		if (item.kind !== 'switch' || !item.projectId) return [item];
		const name = names.get(item.projectId);
		return name ? [{ ...item, name }] : [];
	});
}

/** A chat the orchestrator has just started is the large card under Now for that moment. */
function noteStartedChats(items: readonly ConversationItem[]): void {
	const startedIds: string[] = [];
	for (const item of items) {
		if (item.kind !== 'answer') continue;
		for (const card of item.cards) if (card.action === 'started') startedIds.push(card.chatId);
	}
	const fresh = startedIds.filter((id) => !seenStarts.has(id));
	for (const id of startedIds) seenStarts.add(id);
	if (firstLoadDone && fresh.length) nav.freshCardId = fresh[fresh.length - 1];
	firstLoadDone = true;
}

/** A question of its own: a new chat, whose card is the large one under Now from its first moment. */
async function startNewChat(parts: Part[], sameSender: () => boolean): Promise<void> {
	const agent = localAgents.chosen;
	if (agent) {
		if (!(await signInConfirmed()) || !sameSender()) throw new NotSentError();
		nav.freshCardId = await startLocalAgentChat(agent.agent, agent, wordsOnly(parts));
		return;
	}
	const newId = crypto.randomUUID();
	await sendParts(newId, parts, { onLocalMessage: () => (nav.freshCardId = newId), sameSender });
}

/** After `routeSaid` kept a sentence: the orchestrator answers it itself or asks which card is meant. */
function orchestratorKeepsIt(): boolean {
	const last = routing.consent ? routing.last : null;
	return last?.phase === 'asking' || (last?.phase === 'routed' && last.parts[0]?.target === 'conversation');
}

/**
 * Text typed or dictated with no card open. While the conversation is open or a call runs it goes
 * there: into the call (answered by voice), otherwise as a normal message. On the timeline the
 * orchestrator finds its card, with the person's yes; in every other case it starts a chat of its
 * own, which never becomes the conversation and is never put into an unrelated one.
 * Words, pictures and files take the input area's own way: it replaces personal data, encrypts
 * and uploads. When it fails, the input shows why and keeps the words, so nothing is said here.
 */
export async function say(text: string, attachments: File[] = []): Promise<void> {
	startConversation();
	const words = text.trim();
	if (!words && !attachments.length) return;
	const parts = words ? [words, ...attachments] : attachments;
	const sameSender = rememberSender();
	// As it is at the tap: the conversation may be closed while the words are checked.
	const inConversation = nav.drawer || nav.inCall;
	conversation.busy = true;
	conversation.error = null;
	try {
		const callId = conversationChatId();
		const callState = get(voiceCallController);
		if (!attachments.length && callId && callState.status === 'live' && callState.chatId === callId) {
			if (!(await sayInCall(callId, words, sameSender))) throw new Error(S.sendFailed);
			return;
		}
		if (localAgents.chosen && !inConversation) {
			// The person chose who answers: nothing is sorted into another chat.
			await startNewChat(parts, sameSender);
			return;
		}
		// Right after opening, the conversation may still be on its way to this device: the words
		// wait in the field for it. It is never replaced by a new one while the sync is running.
		await Promise.race([consentRead, new Promise((resolve) => setTimeout(resolve, CONSENT_WAIT_MS))]);
		if (!inConversation && !routing.consent) {
			// Only the account is waited for: a new chat needs nothing that the sync still brings.
			await conversationOnDevice(() => null, sameSender);
			await startNewChat(parts, sameSender);
			return;
		}
		// On the timeline a sentence is sorted from the chat of the consent, not from the last call.
		const from = () => (inConversation ? null : orchestratorChatId) ?? conversationChatId();
		const chatId = await conversationOnDevice(from, sameSender);
		const sorted = !orchestratorChatId || chatId === orchestratorChatId;
		// The sentence may belong to a card; then the answer is written there.
		if (chatId && sorted && (await routeSaid(words, attachments, chatId, sameSender))) return;
		// Choosing a card takes a moment as well.
		stopIfChanged(sameSender);
		if (!inConversation && !(chatId && orchestratorKeepsIt())) {
			await startNewChat(parts, sameSender);
			return;
		}
		if (chatId) {
			await sendParts(chatId, parts, { sameSender });
		} else {
			const newId = crypto.randomUUID();
			await sendParts(newId, parts, { sameSender });
			rememberConversationChat(newId);
		}
		scheduleReload(0);
	} catch (error) {
		console.error('[timeline/conversation] sending failed', error);
		throw error;
	} finally {
		conversation.busy = false;
	}
}

function applyConsent(record: ConsentRecord | null): void {
	if (!record) {
		// Off or not known: an earlier yes no longer counts on this page.
		conversation.consentAvailable = false;
		if (conversation.consent === 'granted') conversation.consent = 'unknown';
		routing.consent = null;
		return;
	}
	conversation.consentAvailable = true;
	conversation.consent = record.state;
	routing.consent = record.state === 'granted';
	const chatId = record.orchestratorChatId;
	orchestratorChatId = chatId ?? null;
	if (!chatId) return;
	// The drawer keeps showing the call; the next visit starts from the chat of the consent.
	if (callChatId) writeStored(chatId);
	else if (chatId !== conversationChatId()) {
		// The conversation was started on another device: it is the same one here.
		conversation.chatId = chatId;
		writeStored(chatId);
		scheduleReload(0);
	}
}

async function connectConsent(): Promise<void> {
	try {
		await watchConsent(applyConsent);
		const record = await readConsent();
		if (record) applyConsent(record);
	} catch (error) {
		console.error('[timeline/conversation] reading the consent failed', error);
		conversation.error = S.consentReadFailed;
	}
}

/**
 * The one-time question, asked once there is a conversation it can belong to. Only an answer
 * the back end has stored counts; nothing is kept or assumed here. `null` means nothing was
 * stored: the question stays, and that is not a No.
 */
export async function answerConsent(granted: boolean): Promise<void> {
	const chatId = conversationChatId();
	if (!chatId) return;
	conversation.busy = true;
	conversation.error = null;
	try {
		const record = await sendConsent(granted ? 'granted' : 'declined', chatId);
		if (record) applyConsent(record);
		else {
			conversation.consentAvailable = false;
			conversation.error = S.consentFailed;
		}
	} catch (error) {
		console.error('[timeline/conversation] saving the consent failed', error);
		conversation.error = S.consentFailed;
	} finally {
		conversation.busy = false;
	}
}

/** The question was shown. */
export function markConsentAsked(): void {
	if (conversation.consent === 'unknown') conversation.consent = 'asked';
}
