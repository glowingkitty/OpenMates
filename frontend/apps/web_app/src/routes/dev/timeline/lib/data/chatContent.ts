/**
 * The newest messages of a chat that this device may not hold, read the way the current app opens
 * a chat (ActiveChat.svelte, loadChat): the Rust core where the page has it, else the server's
 * bounded message window, else the older content request. Nothing here syncs or decrypts itself;
 * every path stores the messages encrypted on this device and applies its own workspace checks.
 *
 * `newestMessages` is for the opened chat and goes at once. `latestMessages`, `latestAnswer` and
 * `queued` are for cards near the screen: only the last few messages, through one slow queue. A
 * chat read this way is stored in part only; the opened chat compares with the chat's own count.
 */
import { get } from 'svelte/store';
import { chatDB, chatSyncService, type Message } from '@repo/ui';
import { fetchAuthenticatedChatMessageWindow } from '@openmates/ui/src/services/authenticatedChatMessageWindow';
import { initialChatHistoryGate } from '@openmates/ui/src/services/initialChatHistoryGate';
import { readRustChatHistoryWindow } from '@openmates/ui/src/services/rustCore/activeChatRustHistory';
import { activeTeamId } from '@openmates/ui/src/stores/teamStore';
import { isPublicChat, publicChat } from '../chat/publicChat';
import { namesFrom } from './hiddenNames';
import { ReadQueue } from './readQueue';

export interface NewestMessages {
	/** Decrypted, oldest first. Empty only when the chat really has no message. */
	messages: Message[];
	hasOlder: boolean;
	/** Where the server's page begins. `messages` may hold older rows of this device that do not join it. */
	from: PagePlace | null;
}

/** A place between two pages, in the server's order: time, then id. */
export interface PagePlace {
	createdAt: number;
	id: string;
}

export function startOf(page: { startCursor: number | null; startCursorMessageId: string | null }): PagePlace | null {
	return page.startCursor === null || page.startCursorMessageId === null ? null : { createdAt: page.startCursor, id: page.startCursorMessageId };
}

/** How long the content request may take to bring the messages (as in the current app). */
const BATCH_LOOKS = 20;
const BATCH_LOOK_MS = 500;

/** The chat is being created here right now: the server has nothing of it to give yet. */
export const isBeingCreated = (chatId: string): boolean => initialChatHistoryGate.pending(chatId);

/**
 * The server could not be reached or failed. A refusal (not signed in, not allowed, another
 * workspace) is an answer, and is never asked again another way.
 */
function mayAskAgain(error: unknown): boolean {
	return error instanceof TypeError || (error instanceof Error && /message-window fetch failed: 5\d\d$/.test(error.message));
}

/** The server failed, could not be reached or asks for fewer requests. */
const serverIsUnwell = (error: unknown): boolean =>
	mayAskAgain(error) || (error instanceof Error && error.message.endsWith('failed: 429'));

/**
 * Reads the newest `limit` messages from the server. Throws when they could not be read.
 * `insist`: a failed window request is followed by the older content request.
 */
export async function newestMessages(chatId: string, limit: number, insist = true): Promise<NewestMessages> {
	// An example, a tip or an announcement comes whole with the app; the server knows no such chat.
	if (isPublicChat(chatId)) return { messages: publicChat(chatId)?.messages ?? [], hasOlder: false, from: null };
	const chat = await chatDB.getChat(chatId);

	if (chat && import.meta.env.VITE_OPENMATES_RUST_CORE === '1') {
		const read = await readRustChatHistoryWindow(chat, {
			anchorMessageId: null,
			activeTeamId: get(activeTeamId),
			localInitialPending: isBeingCreated(chatId)
		});
		if (read) {
			const page = read.reconcile ? await read.reconcile() : read.window;
			return { messages: page.messages, hasOlder: page.hasMoreBefore, from: startOf(page) };
		}
	}

	let failure: unknown;
	try {
		const page = await fetchAuthenticatedChatMessageWindow(chatId, { direction: 'latest', limit });
		if (page.messages.length > 0 || !(Number(chat?.messages_v ?? 0) > 0)) {
			return { messages: page.messages, hasOlder: page.hasMoreBefore, from: startOf(page) };
		}
	} catch (error) {
		if (!insist || !mayAskAgain(error)) throw error;
		failure = error;
		console.warn('[timeline/chat] the message window failed, asking for the chat content', error);
	}

	if (!insist) return { messages: [], hasOlder: false, from: null };
	await chatSyncService.requestChatContentBatch_FOR_HANDLERS_ONLY([chatId]);
	for (let look = 0; look < BATCH_LOOKS; look++) {
		await new Promise((resolve) => setTimeout(resolve, BATCH_LOOK_MS));
		const page = await chatDB.getMessageWindowForChat(chatId, { direction: 'latest', limit });
		if (page.messages.length > 0) return { messages: page.messages, hasOlder: page.hasMoreBefore, from: startOf(page) };
	}
	throw failure ?? new Error('The server did not send the messages of this chat');
}

export interface LatestMessage {
	role: 'user' | 'assistant';
	content: string;
	streaming: boolean;
	id?: string;
	/** When it was written, in seconds. */
	at?: number;
}
export interface LatestMessages {
	/** The last few, oldest first. */
	messages: LatestMessage[];
	/** The chat's message count (`messages_v`) this was read for. */
	version: number;
}
export interface LatestAnswer {
	/** The newest finished answer as decrypted markdown. */
	answer?: string;
	/** The user's newest message. */
	question?: string;
	version: number;
}

/** Messages read for a card. */
const FEW = 4;
/** The chat's last change and its newest message carry times of their own; this much apart is the same. */
const SAME_TIME_S = 5;
/** Faster than this many screens a second, cards only fly past. */
const FAST = 2.5;
/** Calm for this long after fast scrolling, reading goes on. */
const CALM_MS = 180;

/**
 * Four starts a second on average: card reading must never load the server like a sync does. What
 * the cards of one screen need (a phone's eight take about 16 reads) may start early.
 */
const queue = new ReadQueue({ atOnce: 3, gapMs: 250, early: 16, restMs: 5000, maxRestMs: 60_000, needsRest: serverIsUnwell });

let watching = false;
/** Holds the queue while anything on the page scrolls fast. */
function watchScrolling(): void {
	if (watching) return;
	watching = true;
	const last = new WeakMap<EventTarget, { top: number; at: number }>();
	document.addEventListener(
		'scroll',
		(e) => {
			const el = e.target instanceof Element ? e.target : document.scrollingElement;
			if (!el) return;
			const now = { top: el.scrollTop, at: e.timeStamp };
			const before = last.get(el);
			last.set(el, now);
			if (!before || now.at <= before.at || now.at - before.at > CALM_MS) return;
			const screens = Math.abs(now.top - before.top) / Math.max(el.clientHeight, 1);
			if (screens / ((now.at - before.at) / 1000) > FAST) queue.hold(CALM_MS);
		},
		{ capture: true, passive: true }
	);
}

/**
 * Any other read for cards (embeds), through the same queue. Undefined when aborted, rejects with
 * the job's own error. The job must not call `queued` or `latestMessages` and wait for it.
 * `canWait`, here and below: true while nobody looks at what is read; other reads go first then.
 */
export function queued<T>(job: () => Promise<T>, signal?: AbortSignal, canWait?: () => boolean): Promise<T | undefined> {
	watchScrolling();
	return queue.add(job, signal, null, canWait);
}

/**
 * The last few messages of a chat: from this device when it has the newest ones, else asked from
 * the server. Undefined when aborted, refused or failed (said in the console).
 */
export async function latestMessages(chatId: string, signal?: AbortSignal, canWait?: () => boolean): Promise<LatestMessages | undefined> {
	if (signal?.aborted) return undefined;
	watchScrolling();
	try {
		const chat = await chatDB.getChat(chatId);
		const version = Number(chat?.messages_v ?? 0);
		const here = await chatDB.getMessageWindowForChat(chatId, { direction: 'latest', limit: FEW });
		if (signal?.aborted) return undefined;
		const newest = here.messages.reduce<Message | undefined>((a, m) => (a && a.created_at >= m.created_at ? a : m), undefined);
		const upToDate =
			isBeingCreated(chatId) ||
			(!!newest &&
				((!here.hasMoreBefore && here.messages.length >= version) ||
					(newest.role === 'assistant' && newest.created_at >= Number(chat?.last_edited_overall_timestamp ?? Infinity) - SAME_TIME_S)));
		if (upToDate) return { messages: readable(here.messages), version };
		return await queue.add(
			async () => {
				const page = await newestMessages(chatId, FEW, false);
				const after = await chatDB.getChat(chatId);
				return { messages: readable(page.messages), version: Number(after?.messages_v ?? version) };
			},
			signal,
			chatId,
			canWait
		);
	} catch (error) {
		console.warn('[timeline] the last messages of a chat could not be read for its card', error);
		return undefined;
	}
}

/** Messages searched for the person's first one; the first page the opened chat reads is as long. */
const FIRST_PAGE = 30;

/**
 * The person's messages as far as this device holds them, oldest first, and whether the chat's
 * first message is among them. `ask`: when it is not, one page is read through the slow queue.
 * Of a chat longer than that page, the oldest message of the page is the first one known. Names
 * hidden from the AI are put back: these words are only for this device.
 */
export async function ownMessages(chatId: string, ask?: AbortSignal, canWait?: () => boolean): Promise<{ messages: string[]; whole: boolean }> {
	const words = (rows: Message[]): string[] => {
		const named = namesFrom(rows);
		return [...rows]
			.sort((a, b) => a.created_at - b.created_at)
			.flatMap((m) => (m.role === 'user' && typeof m.content === 'string' && m.content.trim() ? [named(m.content)] : []));
	};
	const version = Number((await chatDB.getChat(chatId))?.messages_v ?? 0);
	const here = await chatDB.getMessageWindowForChat(chatId, { direction: 'latest', limit: FIRST_PAGE });
	const whole = !here.hasMoreBefore && (isBeingCreated(chatId) || here.messages.length >= version);
	if (whole || !ask || here.messages.length >= FIRST_PAGE) return { messages: words(here.messages), whole };
	const page = await queued(() => newestMessages(chatId, FIRST_PAGE, false), ask, canWait);
	return page ? { messages: words(page.messages), whole: !page.hasOlder } : { messages: words(here.messages), whole };
}

/** Puts back the names that the messages held here hid from the AI. Only for what this device draws. */
export async function hiddenNames(chatId: string): Promise<(text: string) => string> {
	return namesFrom((await chatDB.getMessageWindowForChat(chatId, { direction: 'latest', limit: FIRST_PAGE })).messages);
}

/** The newest finished answer and the newest question, from the same read as `latestMessages`. */
export async function latestAnswer(chatId: string, signal?: AbortSignal): Promise<LatestAnswer | undefined> {
	const read = await latestMessages(chatId, signal);
	if (!read) return undefined;
	const newest = (role: LatestMessage['role']): string | undefined =>
		read.messages.findLast((m) => m.role === role && !m.streaming)?.content;
	return { answer: newest('assistant'), question: newest('user'), version: read.version };
}

function readable(rows: Message[]): LatestMessage[] {
	return [...rows]
		.sort((a, b) => a.created_at - b.created_at)
		.slice(-FEW)
		.flatMap((m) =>
			(m.role === 'assistant' || m.role === 'user') && typeof m.content === 'string' && m.content.trim() !== ''
				? [{ role: m.role, content: m.content, streaming: m.status === 'streaming', id: m.message_id, at: m.created_at }]
				: []
		);
}
