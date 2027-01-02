/**
 * The opened card's chat, from the account's real data on this device: the chat row
 * (`chatDB.getChat`), its decrypted title and icon (`chatMetadataCache`), its messages
 * (`chatDB.getMessagesForChat`, already decrypted) and the decrypted follow-up suggestions
 * (chat key from `chatKeyManager`). Live answers stream in through the existing
 * `chatSyncService` events; the stored message replaces the streamed text when it lands.
 * The start-up sync does not bring the messages of every chat, so messages this device lacks
 * are asked from the server the way the current app does (data/chatContent.ts), earlier ones on
 * scrolling up. A chat of which only some messages are stored counts as incomplete until then.
 * An Incognito chat comes from this browser tab alone (`incognitoChatService`).
 * One thread at a time: opening another card replaces it. Failures land in `thread.error`
 * and are shown, never swallowed.
 */
import { activeChatStore, chatDB, chatSyncService, type Chat, type Message } from '@repo/ui';
import { chatMetadataCache } from '@openmates/ui/src/services/chatMetadataCache';
import { chatKeyManager } from '@openmates/ui/src/services/encryption/ChatKeyManager';
import { decryptArrayWithChatKey } from '@openmates/ui/src/services/cryptoService';
import { fetchAuthenticatedChatMessageWindow } from '@openmates/ui/src/services/authenticatedChatMessageWindow';
import { incognitoChatService } from '@openmates/ui/src/services/incognitoChatService';
import { runningChatIds } from '@openmates/ui/src/stores/chatActivityStore';
import { isBeingCreated, newestMessages, startOf, type PagePlace } from '../data/chatContent';
import { isRefusal } from '../data/refusal';
import { visitor } from '../shell/visitor.svelte';
import { notAsked } from './notAsked';
import { leftBehind } from './leftBehind';
import { inOrder } from './order';
import { isPublicChat, publicChat } from './publicChat';
import { isReadable } from './readable';

export interface ThreadMessage {
	id: string;
	role: 'user' | 'assistant' | 'system';
	content: string;
	createdAt: number;
	/** The question an answer belongs to, where it is known. */
	answerTo?: string;
	streaming: boolean;
	/** The model thought before answering. */
	thinking: boolean;
	/** The model that wrote the answer, as the answer itself names it; never guessed. */
	model?: string;
	/** What the check hid in a question, and the stand-ins the AI got instead. Only for drawing: `content` keeps the stand-ins. */
	pii_mappings?: Message['pii_mappings'];
}

export const thread = $state<{
	chatId: string | null;
	chat: Chat | null;
	title: string | null;
	icon: string | null;
	category: string | null;
	messages: ThreadMessage[];
	followUps: string[];
	/** The assistant is typing (task started, no chunk yet). */
	typing: boolean;
	loaded: boolean;
	/** Nothing of the chat can be shown yet: the server is being asked, or its key is on the way. */
	fetching: boolean;
	/** Earlier messages than the shown ones exist on the server. */
	hasOlder: boolean;
	error: string | null;
	/** Bumped when an embed of this chat updates, so message content re-resolves it. */
	embedTick: number;
}>({
	chatId: null,
	chat: null,
	title: null,
	icon: null,
	category: null,
	messages: [],
	followUps: [],
	typing: false,
	loaded: false,
	fetching: false,
	hasOlder: false,
	error: null,
	embedTick: 0
});

/** The newest messages the server returns in one window. */
const WINDOW = 30;
/** Events of the start-up sync that can bring this chat, its key or its messages. */
const SYNC_EVENTS = [
	'phase_1_last_chat_ready',
	'phase_2_last_20_chats_ready',
	'phase_3_last_100_chats_ready',
	'load_more_chats_ready',
	'phasedSyncComplete',
	'syncComplete'
];

let generation = 0;
/** The server was asked for the newest messages of this chat; a failed request may be repeated. */
let asked = false;
let asking = false;
/** Ends when the newest messages are read or could not be; never rejects. */
let newestRead: Promise<void> = Promise.resolve();
/** What the server said about earlier messages; unknown until it was asked. */
let olderOnServer: boolean | null = null;
let loadingOlder = false;
/**
 * Where the messages read from the server so far begin: always the server's own place. The device may
 * hold a loose older piece, and going on from that one would skip what lies between.
 */
let oldest: PagePlace | null = null;
/** The messages are here, but their key is not; it comes with the sync. */
let keyTimer: ReturnType<typeof setTimeout> | undefined;
const KEY_WAIT_MS = 20_000;
/** Messages shown while paging back. The device keeps only some pages, the open chat keeps all. */
const paged = new Map<string, ThreadMessage>();
/** Answers received here whose stored row has not landed yet; they stay on screen meanwhile. */
const unsaved = new Set<string>();
/** Answer -> its question, as the arriving answer named it: not every stored row keeps that. */
const questionOf = new Map<string, string>();
let unlisten: (() => void) | null = null;
/** The chat the app had open before a card was opened; given back when the card closes. */
let activeBefore: string | null = null;

function toThread(m: Message): ThreadMessage | null {
	if (!isReadable(m.content)) return null;
	// What the server says instead of an answer stands where the answer would.
	const role = m.role === 'user' || m.role === 'assistant' ? m.role : isRefusal(m) ? 'assistant' : 'system';
	return {
		id: m.message_id,
		role,
		content: m.content,
		createdAt: m.created_at ?? 0,
		answerTo: m.user_message_id ?? questionOf.get(m.message_id),
		streaming: m.status === 'streaming',
		thinking: m.has_thinking === true || !!m.thinking_content,
		model: m.model_name || undefined,
		pii_mappings: m.pii_mappings
	};
}

/** Plain suggestion text, cleaned the way the current app's FollowUpSuggestions does. */
function cleanSuggestion(s: string): string {
	// An inert document: markup in a suggestion is read as text and never runs or loads anything.
	const text = new DOMParser().parseFromString(s, 'text/html').body.textContent ?? '';
	return text.replace(/^\s*\[[^\]]+\]\s*/, '').trim();
}

async function readFollowUps(chat: Chat): Promise<string[]> {
	if (!chat.encrypted_follow_up_request_suggestions) return [];
	const key = chatKeyManager.getKeySync(chat.chat_id);
	if (!key) return [];
	const list = (await decryptArrayWithChatKey(chat.encrypted_follow_up_request_suggestions, key)) ?? [];
	return [...new Set(list.map(cleanSuggestion).filter((s) => s.length > 0))].slice(0, 3);
}

async function reload(chatId: string, gen: number): Promise<void> {
	if (isPublicChat(chatId)) return showPublic(chatId);
	try {
		const secret = await incognitoChatService.getChat(chatId);
		if (secret) return await showIncognito(secret, gen);
		const chat = (await chatDB.getChat(chatId)) ?? null;
		const rows = await chatDB.getMessagesForChat(chatId);
		if (gen !== generation) return;
		const here = rows.map(toThread).filter((m): m is ThreadMessage => m !== null);
		const stored = [...new Map([...paged, ...here.map((m) => [m.id, m] as const)]).values()]
			.filter(joins);
		for (const m of stored) unsaved.delete(m.id);
		// A received answer that is not stored yet stays at the end.
		const pending = thread.messages.filter((m) => unsaved.has(m.id));
		thread.messages = [...inOrder(stored), ...pending];
		thread.chat = chat;
		if (chat) {
			const meta = await chatMetadataCache.getDecryptedMetadata(chat);
			const followUps = await readFollowUps(chat);
			if (gen !== generation) return;
			thread.title = chat.title || meta?.title?.trim() || null;
			thread.icon = meta?.icon ?? null;
			thread.category = meta?.category ?? null;
			thread.followUps = notAsked(followUps, thread.messages);
		}
		const onServer = chat?.messages_v ?? 0;
		thread.hasOlder = olderOnServer ?? (chat?.message_window_has_more_before === true || rows.length < onServer);
		thread.error = null;
		// What a visitor sees is on this device only: their own chat, or one opened by its shared link.
		const onlyHere = chat?.is_anonymous || visitor.here;
		if (onlyHere) thread.hasOlder = false;
		// Also a chat that looks complete here is asked for once: its count on this device may be as old
		// as its messages, and the ones in between would then be missing without a word.
		if (!onlyHere && !asked && !(rows.length > 0 && isBeingCreated(chatId))) {
			newestRead = askServer(chatId, gen, new Set(rows.map((m) => m.message_id)));
		} else if (!asking) {
			waitForKey(chatId, gen, rows.length > 0 && thread.messages.length === 0);
		}
		if (!thread.fetching) thread.loaded = true;
	} catch (error) {
		if (gen !== generation) return;
		console.error('[timeline/chat] loading the chat failed', error);
		thread.fetching = false;
		thread.error = error instanceof Error ? error.message : String(error);
		thread.loaded = true;
	}
}

/** An example, a tip or an announcement: all of it comes with the app, and the server knows no such chat. */
function showPublic(chatId: string): void {
	const found = publicChat(chatId);
	thread.chat = found?.chat ?? null;
	thread.title = found?.chat.title ?? null;
	thread.icon = found?.chat.icon?.split(',')[0] ?? null;
	thread.category = found?.chat.category ?? null;
	thread.messages = (found?.messages ?? []).map(toThread).filter((m): m is ThreadMessage => m !== null);
	thread.hasOlder = false;
	thread.fetching = false;
	thread.error = found ? null : 'no such public chat';
	thread.loaded = true;
}

/** An Incognito chat is all in this browser tab: no saved chat, key or server is asked about it. */
async function showIncognito(chat: Chat, gen: number): Promise<void> {
	const stored = (await incognitoChatService.getMessagesForChat(chat.chat_id)).map(toThread).filter((m): m is ThreadMessage => m !== null);
	if (gen !== generation) return;
	for (const m of stored) unsaved.delete(m.id);
	thread.messages = [...inOrder(stored), ...thread.messages.filter((m) => unsaved.has(m.id))];
	thread.chat = chat;
	thread.title = chat.title?.trim() || null;
	thread.icon = chat.icon ?? null;
	thread.category = chat.category ?? null;
	thread.followUps = [];
	thread.hasOlder = false;
	thread.fetching = false;
	thread.error = null;
	thread.loaded = true;
}

/** Messages without a readable word are not an empty chat: it stays loading until its key is here. */
function waitForKey(chatId: string, gen: number, unreadable: boolean): void {
	clearTimeout(keyTimer);
	thread.fetching = unreadable;
	if (!unreadable) return;
	keyTimer = setTimeout(() => {
		if (gen !== generation || thread.messages.length > 0) return;
		console.error('[timeline/chat] the messages of this chat cannot be read here', { hasKey: !!chatKeyManager.getKeySync(chatId) });
		thread.fetching = false;
		thread.error = 'its messages cannot be read on this device yet';
	}, KEY_WAIT_MS);
}

/** False for a loose older piece on this device: messages before it are missing until the pages reach it. */
const joins = (m: ThreadMessage): boolean => olderOnServer !== true || !oldest || m.createdAt >= oldest.createdAt;

/** The first of these rows in the server's order; rows without words count too, or they would be asked for again. */
function firstOf(rows: Message[]): PagePlace | null {
	return rows.reduce<PagePlace | null>((first, m) => {
		const at = m.created_at ?? 0;
		return first && (first.createdAt < at || (first.createdAt === at && first.id <= m.message_id)) ? first : { createdAt: at, id: m.message_id };
	}, null);
}

/** Brings the newest messages to this device. Until something can be shown, the chat says that it is loading. */
async function askServer(chatId: string, gen: number, held: Set<string>): Promise<void> {
	asked = true;
	asking = true;
	thread.fetching = thread.messages.length === 0;
	try {
		const newest = await newestMessages(chatId, WINDOW);
		if (gen !== generation) return;
		// All of it is here when the page brought nothing new and the count is reached. A page that knows of
		// nothing earlier while messages are missing is not believed: the next one settles it.
		const count = thread.chat?.messages_v ?? 0;
		const known = new Set([...held, ...newest.messages.map((m) => m.message_id)]);
		const whole = count > 0 && held.size >= count && known.size === held.size;
		olderOnServer = !whole && (newest.hasOlder || (newest.messages.length > 0 && known.size < count));
		oldest = newest.from ?? firstOf(newest.messages);
		// The Rust core may show rows this device does not store itself.
		for (const row of newest.messages) {
			const m = toThread(row);
			if (m) paged.set(m.id, m);
		}
		asking = false;
		await reload(chatId, gen);
	} catch (error) {
		if (gen !== generation) return;
		// The next event of this chat or of the sync asks again.
		asked = false;
		thread.fetching = false;
		console.error('[timeline/chat] asking the server for messages failed', error);
		if (thread.messages.length === 0) thread.error = error instanceof Error ? error.message : String(error);
	} finally {
		if (gen === generation) {
			asking = false;
			thread.loaded = true;
		}
	}
}

/** "Try again" after a failure: the whole chat is read once more. */
export function retryThread(): void {
	if (!thread.chatId) return;
	asked = false;
	thread.error = null;
	thread.fetching = thread.messages.length === 0;
	void reload(thread.chatId, generation);
}

/** At the top of the chat no further scrolling asks again, so a failed page is asked for again here. */
const PAGE_WAITS_MS = [1_000, 3_000, 8_000];

async function pageBefore(chatId: string, from: PagePlace, gen: number): Promise<Awaited<ReturnType<typeof fetchAuthenticatedChatMessageWindow>> | undefined> {
	for (let round = 0; ; round++) {
		try {
			return await fetchAuthenticatedChatMessageWindow(chatId, {
				direction: 'before',
				limit: WINDOW,
				beforeTimestamp: from.createdAt,
				beforeMessageId: from.id
			});
		} catch (error) {
			if (gen !== generation) return undefined;
			// A refusal is an answer; only too many requests (429) may be asked again.
			const refused = error instanceof Error && /failed: 4(?!29)\d\d$/.test(error.message);
			if (refused || round >= PAGE_WAITS_MS.length) throw error;
			console.warn('[timeline/chat] earlier messages did not come, asking again', error);
			await new Promise((resolve) => setTimeout(resolve, PAGE_WAITS_MS[round]));
			if (gen !== generation) return undefined;
		}
	}
}

/** Adds the messages before the first shown one. True when a page arrived. */
export async function loadOlder(): Promise<boolean> {
	const chatId = thread.chatId;
	if (!chatId || !thread.hasOlder || loadingOlder) return false;
	const gen = generation;
	loadingOlder = true;
	try {
		// Where the newest page begins must be known first, or its answer and this one overwrite each other.
		if (asking) await newestRead;
		if (gen !== generation || !thread.hasOlder) return false;
		const shown = thread.messages[0];
		const from = oldest ?? (shown && { createdAt: shown.createdAt, id: shown.id });
		if (!from) return false;
		// Reading a page may drop others from the device; what is shown stays.
		for (const m of thread.messages) if (!m.streaming && !unsaved.has(m.id)) paged.set(m.id, m);
		const page = await pageBefore(chatId, from, gen);
		if (gen !== generation || !page) return false;
		olderOnServer = page.hasMoreBefore && page.messages.length > 0;
		oldest = startOf(page) ?? oldest;
		for (const row of page.messages) {
			const m = toThread(row);
			if (m) paged.set(m.id, m);
		}
		await reload(chatId, gen);
		return gen === generation && page.messages.length > 0;
	} catch (error) {
		// The shown messages stay; scrolling up again asks again.
		console.error('[timeline/chat] loading earlier messages failed', error);
		return false;
	} finally {
		if (gen === generation) loadingOlder = false;
	}
}

type Detail = Record<string, unknown>;
const detailOf = (e: Event): Detail => ((e as CustomEvent<Detail>).detail ?? {}) as Detail;

function listen(chatId: string, gen: number): () => void {
	const mine = (d: Detail): boolean => d.chat_id === chatId || d.chatId === chatId;
	const handlers: [string, (e: Event) => void][] = [
		[
			'aiTypingStarted',
			(e) => {
				if (mine(detailOf(e))) thread.typing = true;
			}
		],
		[
			'aiMessageChunk',
			(e) => {
				const d = detailOf(e);
				if (!mine(d) || typeof d.message_id !== 'string') return;
				const content = typeof d.full_content_so_far === 'string' ? d.full_content_so_far : '';
				const final = d.is_final_chunk === true;
				thread.typing = false;
				unsaved.add(d.message_id);
				if (typeof d.user_message_id === 'string') questionOf.set(d.message_id, d.user_message_id);
				const left = leftBehind(thread.messages, d.message_id, questionOf.get(d.message_id)).filter((id) => unsaved.has(id));
				if (left.length > 0) {
					for (const id of left) unsaved.delete(id);
					thread.messages = thread.messages.filter((m) => !left.includes(m.id));
				}
				const at = thread.messages.findIndex((m) => m.id === d.message_id);
				const next: ThreadMessage = {
					id: d.message_id,
					role: 'assistant',
					content,
					createdAt: at >= 0 ? thread.messages[at].createdAt : Date.now() / 1000,
					answerTo: questionOf.get(d.message_id),
					streaming: !final,
					thinking: at >= 0 && thread.messages[at].thinking,
					model: typeof d.model_name === 'string' && d.model_name ? d.model_name : at >= 0 ? thread.messages[at].model : undefined
				};
				if (at >= 0) thread.messages[at] = next;
				else thread.messages = [...thread.messages, next];
			}
		],
		[
			'aiTaskEnded',
			(e) => {
				if (!mine(detailOf(e))) return;
				thread.typing = false;
				void reload(chatId, gen);
			}
		],
		[
			'chatUpdated',
			(e) => {
				if (mine(detailOf(e))) void reload(chatId, gen);
			}
		],
		[
			// Deleted here or on another device: the copy kept for paging goes too, or it would stay on screen.
			'messageDeleted',
			(e) => {
				const d = detailOf(e);
				if (!mine(d) || typeof d.messageId !== 'string') return;
				paged.delete(d.messageId);
				unsaved.delete(d.messageId);
				dropLocalMessage(d.messageId);
				void reload(chatId, gen);
			}
		],
		[
			'embedUpdated',
			(e) => {
				if (mine(detailOf(e))) thread.embedTick += 1;
			}
		]
	];
	for (const [name, fn] of handlers) chatSyncService.addEventListener(name, fn);
	// On a device that never held the chat, its row and key arrive with the sync.
	const onSync = (): void => {
		if (!thread.chat || thread.messages.length === 0) void reload(chatId, gen);
	};
	for (const name of SYNC_EVENTS) chatSyncService.addEventListener(name, onSync);
	// The send path announces its own changes on the window.
	const local = (e: Event): void => {
		if (mine(detailOf(e))) void reload(chatId, gen);
	};
	window.addEventListener('chatUpdated', local);
	const offKey = chatKeyManager.onKeyReady((ready) => {
		if (ready === chatId) void reload(chatId, gen);
	});
	// An answer that began before the card was opened sends no start event, so the
	// app's own list of running chats says it. Only a change counts: other chats
	// starting or ending must not bring the line back after the last words arrived.
	let running = false;
	const offRunning = runningChatIds.subscribe((ids) => {
		const now = ids.has(chatId);
		if (now === running) return;
		running = now;
		thread.typing = now && !thread.messages.some((m) => m.streaming);
	});
	return () => {
		offRunning();
		offKey();
		window.removeEventListener('chatUpdated', local);
		for (const [name, fn] of handlers) chatSyncService.removeEventListener(name, fn);
		for (const name of SYNC_EVENTS) chatSyncService.removeEventListener(name, onSync);
	};
}

/** Opened at the tap; the screen that asks for the same chat a moment later finds it being read. */
let ahead = false;

/**
 * Shows the chat behind a card; calling it again with the same id only refreshes. `early` is the
 * call at the tap, before the screen exists: the screen's own first call then reads nothing twice.
 */
export function openThread(chatId: string, early = false): void {
	if (thread.chatId === chatId) {
		if (!ahead) void reload(chatId, generation);
		ahead = false;
		return;
	}
	closeThread();
	ahead = early;
	generation += 1;
	thread.chatId = chatId;
	// The app's services load missing embeds, resolve embed links and fetch waiting messages
	// for the active chat. The address stays as it is.
	activeBefore = activeChatStore.get();
	activeChatStore.setWithoutHashUpdate(chatId);
	unlisten = listen(chatId, generation);
	void reload(chatId, generation);
}

export function closeThread(): void {
	unlisten?.();
	unlisten = null;
	if (thread.chatId && activeChatStore.get() === thread.chatId) activeChatStore.setWithoutHashUpdate(activeBefore);
	activeBefore = null;
	ahead = false;
	generation += 1;
	unsaved.clear();
	paged.clear();
	asked = false;
	asking = false;
	clearTimeout(keyTimer);
	olderOnServer = null;
	loadingOlder = false;
	oldest = null;
	Object.assign(thread, {
		chatId: null,
		chat: null,
		title: null,
		icon: null,
		category: null,
		messages: [],
		followUps: [],
		typing: false,
		loaded: false,
		fetching: false,
		hasOlder: false,
		error: null
	});
}

/** Shows the user's own message at once; the stored row replaces it on the next reload. */
export function addLocalMessage(message: Message): void {
	if (message.chat_id !== thread.chatId || thread.messages.some((m) => m.id === message.message_id)) return;
	const own = toThread(message);
	if (own) thread.messages = [...thread.messages, own];
}

export function dropLocalMessage(messageId: string): void {
	thread.messages = thread.messages.filter((m) => m.id !== messageId);
}

/** Newest assistant message, the one a question or the result comes from. */
export function newestAnswer(): ThreadMessage | undefined {
	for (let i = thread.messages.length - 1; i >= 0; i--) {
		if (thread.messages[i].role === 'assistant') return thread.messages[i];
	}
	return undefined;
}
