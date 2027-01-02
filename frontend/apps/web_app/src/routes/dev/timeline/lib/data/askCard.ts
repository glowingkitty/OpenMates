/**
 * Asks the server for the title and the picture of one new answer or one older chat
 * (`timeline_card_get` over the open connection). The only way a chat's text leaves this device for a card.
 *
 * Private details are replaced here, always, by the same two checks a message goes through before
 * it is sent; a caller cannot skip them and never has to do them itself. When a check cannot
 * finish, or the server gives no receipt for it, nothing leaves the device. An account the server
 * makes no cards for sends no text at all, and an older chat only when its picture was not paid yet.
 *
 * One request runs at a time, for new answers and older chats together. Once the server says that
 * it makes no more cards for this account, nothing is asked again until the account changes. New
 * answers and older chats have a limit of their own: reaching one does not stop the other. Off
 * unless the web app was built with VITE_TIMELINE_CARDS=1.
 */
import { redactTextForRouting } from '@openmates/ui/src/components/enter_message/handlers/sendHandlers';
import { filterWithFreshPersonalPrivacy, freshPersonalPrivacyForSend, type PrivacySendReceipt } from '@openmates/ui/src/services/preparedPrivacyForSend';
import { webSocketService } from '@openmates/ui/src/services/websocketService';
import { usesProductionApi } from '../shell/environment';
import { onAccountChange } from './accountScope';

/** The server refuses more than this. */
export const MAX_MESSAGES = 12;
export const MAX_CHARACTERS = 24_000;

export interface CardText {
	role: 'user' | 'assistant';
	content: string;
}

export interface CardQuestion {
	chatId: string;
	/** The id of the new answer; without it the request is about the older chat itself. */
	answerId?: string;
	/** As they are stored, oldest first. The oldest are left out when they are too many or too long. */
	messages: CardText[];
	/** The language of the chat, such as "de". */
	language: string;
	/** An earlier result for the same answer or chat never arrived (`lost`). */
	retry?: boolean;
}

/** What came back. `left`: how many more this account may have; null when the server did not say. */
export type CardReply =
	| { status: 'ready'; title: string; picture: Record<string, unknown> | null; left: number | null }
	/** Nothing for this one; the next may be asked for. */
	| { status: 'skipped'; reason: string; left: number | null }
	/** `retry`: worth another try. `lost`: it was sent and no result arrived. */
	| { status: 'failed'; reason: string; retry: boolean; lost?: true; left: number | null }
	/** No more in this visit; with `account_limit` or `older_chats_off` no more of this kind (new answers or older chats). */
	| { status: 'stopped'; reason: string; left: number | null };

/** Whether cards may be asked for at all. */
export const cardsSwitchedOn = (): boolean => import.meta.env.VITE_TIMELINE_CARDS === '1' && !usesProductionApi();

type Stopped = Extract<CardReply, { status: 'stopped' }>;
type Kind = 'new_answer' | 'older_chat';
const kindOf = (question: Pick<CardQuestion, 'answerId'>): Kind => (question.answerId ? 'new_answer' : 'older_chat');
/** Set once the server said that there are no more at all. */
let stopped: Stopped | null = null;
/** The kinds whose own limit is reached, or that are off for this account. */
const reached = new Map<Kind, Stopped>();
/** The kinds the server makes for this account; asked once per account and kind, without any text. */
const allowed = new Set<Kind>();
/** The same for a check that begins early (checkAhead.ts); null until it is asked, or when nobody answered. */
let made: Promise<boolean> | null = null;
let olderAskedAt = -Infinity;
/** Changes with the account; what was asked for another one is dropped. */
let account = 0;
let running = new AbortController();
let queue: Promise<unknown> = Promise.resolve();

function begin(): void {
	account += 1;
	stopped = null;
	reached.clear();
	allowed.clear();
	made = null;
	olderAskedAt = -Infinity;
	running.abort();
	running = new AbortController();
}
onAccountChange(begin, begin);

const skipped = (reason: string): CardReply => ({ status: 'skipped', reason, left: null });

/**
 * Undefined when `signal` was aborted or the account changed; a result that comes afterwards is
 * dropped. Never throws for what the server or the check says.
 */
export function askCard(question: CardQuestion, signal: AbortSignal): Promise<CardReply | undefined> {
	const mine = account;
	const either = AbortSignal.any([signal, running.signal]);
	const gone = (): boolean => either.aborted || mine !== account;
	const turn = queue.then(async () => {
		if (gone()) return undefined;
		if (!cardsSwitchedOn()) return { status: 'stopped', reason: 'switched_off', left: null } as const;
		const ended = stopped ?? reached.get(kindOf(question));
		if (ended) return ended;
		const reply = await ask(question, either, gone);
		return gone() ? undefined : reply;
	});
	queue = turn.catch(() => undefined);
	return turn;
}

/**
 * Whether the server makes cards of new answers for this account, asked without any text and once per
 * account. For what is only worth doing then; every request is still answered on its own.
 */
export function cardsAreMade(question: Omit<CardQuestion, 'messages'> & { answerId: string }): Promise<boolean> {
	if (made) return made;
	const mine = account;
	const { signal } = running;
	const gone = (): boolean => signal.aborted || mine !== account;
	const turn = queue.then(async (): Promise<boolean | null> => {
		if (gone() || !cardsSwitchedOn() || stopped) return false;
		if (allowed.has(kindOf(question))) return true;
		const connection = webSocketService.getConnectionForSend();
		if (!connection) return null;
		const reply = await askFirst({ ...question, messages: [] }, connection, signal, gone);
		// A chat that has just begun may be unknown to the server yet; that says nothing about the account.
		return !reply || reply.status === 'skipped' ? !gone() : reply.status === 'failed' ? null : false;
	});
	queue = turn.catch(() => undefined);
	const answer = turn.then(
		(known) => {
			if (known === null && made === answer) made = null;
			return known === true;
		},
		(error) => {
			if (made === answer) made = null;
			throw error;
		}
	);
	made = answer;
	return answer;
}

/**
 * Whether the server makes cards of older chats for this account, asked without any text. Null when
 * nobody answered, or when the answer was only about this chat, such as one that is shared. A chat that is not
 * among the newest or that was paid already is refused only after the list was read, so that says yes.
 */
export function olderCardsAreMade(chatId: string, language: string): Promise<boolean | null> {
	const mine = account;
	const { signal } = running;
	const gone = (): boolean => signal.aborted || mine !== account;
	const turn = queue.then(async (): Promise<boolean | null> => {
		if (gone() || !cardsSwitchedOn() || stopped || reached.has('older_chat')) return false;
		if (allowed.has('older_chat')) return true;
		const connection = webSocketService.getConnectionForSend();
		if (!connection) return null;
		const reply = await askFirst({ chatId, language, messages: [] }, connection, signal, gone);
		if (!reply || (reply.status === 'skipped' && ['not_newest', 'already_done', 'running'].includes(reply.reason))) return !gone();
		return reply.status === 'stopped' ? false : null;
	});
	queue = turn.catch(() => undefined);
	return turn;
}

/** Newest first until the server's limits are reached; what is too long alone loses its end. */
function fitting(messages: CardText[]): CardText[] {
	const kept: CardText[] = [];
	let left = MAX_CHARACTERS;
	for (const { role, content } of messages.filter((m) => m.content.trim()).reverse()) {
		if (kept.length === MAX_MESSAGES || (kept.length > 0 && content.length > left)) break;
		kept.unshift({ role, content: content.slice(0, left) });
		left -= content.length;
	}
	return kept;
}

type Safe = { messages: CardText[]; receipt: PrivacySendReceipt };

/** The texts with every private detail replaced, and the server's receipt for one request with them. */
async function withoutPrivate(messages: CardText[], requestId: string): Promise<Safe | null> {
	const checked: CardText[] = [];
	for (const { role, content } of messages) {
		const safe = await redactTextForRouting(content);
		if (safe === null) return null;
		checked.push({ role, content: safe });
	}
	// Asked last: the receipt holds for a short time, one request and this connection.
	const receipt = await freshPersonalPrivacyForSend(requestId);
	if (!receipt.generation || !receipt.receiptId) return null;
	return { messages: checked.map(({ role, content }) => ({ role, content: filterWithFreshPersonalPrivacy(content, receipt).content })), receipt };
}

const ANSWER_MESSAGE = 'timeline_card';
/** The model may take a minute on a bad day; the server itself gives up later. */
const ANSWER_TIMEOUT_MS = 90_000;
/** Without text the server answers at once; one that knows no cards never does. */
const FIRST_ANSWER_TIMEOUT_MS = 10_000;

/** One message to the server and its answer; null when none arrived. */
async function exchange(payload: Record<string, unknown>, connection: object | null, signal: AbortSignal, timeout = ANSWER_TIMEOUT_MS): Promise<Record<string, unknown> | null> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let end = (): void => undefined;
	let receive = (_: unknown): void => undefined;
	try {
		return await new Promise((resolve, reject) => {
			end = () => resolve(null);
			timer = setTimeout(end, timeout);
			signal.addEventListener('abort', end);
			// An answer goes to the connection that asked; after a new one it never arrives.
			webSocketService.addEventListener('close', end);
			receive = (answer) => {
				if (isObject(answer) && answer.request_id === payload.request_id) resolve(answer);
			};
			webSocketService.on(ANSWER_MESSAGE, receive);
			webSocketService.sendMessage('timeline_card_get', payload, { expectedConnection: connection }).catch(reject);
		});
	} finally {
		clearTimeout(timer);
		signal.removeEventListener('abort', end);
		webSocketService.removeEventListener('close', end);
		webSocketService.off(ANSWER_MESSAGE, receive);
	}
}

/** Older chats leave room in the server's allowance of receipts for what the person sends meanwhile. */
export const OLDER_CHAT_PAUSE_MS = 4000;
async function pauseForOlderChats(signal: AbortSignal): Promise<void> {
	const wait = olderAskedAt + OLDER_CHAT_PAUSE_MS - performance.now();
	if (wait > 0) {
		await new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, wait);
			signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
		});
	}
	olderAskedAt = performance.now();
}

const unsent: Extract<CardReply, { status: 'failed' }> = { status: 'failed', reason: 'unavailable', retry: true, left: null };

const frameOf = ({ chatId, answerId, language, retry }: CardQuestion, requestId: string, sent: CardText[], receipt?: PrivacySendReceipt): Record<string, unknown> => ({
	request_id: requestId,
	chat_id: chatId,
	...(answerId ? { answer_id: answerId } : {}),
	...(receipt ? { turn_id: requestId, privacy_receipt_id: receipt.receiptId, privacy_generation: receipt.generation } : {}),
	retry: retry === true,
	language,
	messages: sent
});

/** The first question of an account and of every older chat, without any text; null when the text may follow. */
async function askFirst(question: CardQuestion, connection: object, signal: AbortSignal, gone: () => boolean): Promise<CardReply | null> {
	const first = await exchange(frameOf(question, crypto.randomUUID(), []), connection, signal, FIRST_ANSWER_TIMEOUT_MS);
	if (gone()) return skipped('cancelled');
	if (!first && webSocketService.getConnectionForSend() !== connection) return unsent;
	if (!first) return remember(question, { status: 'stopped', reason: 'not_there', left: null });
	const reply = readReply(first, question.chatId);
	if (reply.status !== 'skipped') return remember(question, reply);
	// Every other reason is about this chat, such as one that is shared.
	if (reply.reason !== 'no_text') return reply;
	allowed.add(kindOf(question));
	return null;
}

async function ask(question: CardQuestion, signal: AbortSignal, gone: () => boolean): Promise<CardReply> {
	const { chatId, answerId, messages } = question;
	const connection = webSocketService.getConnectionForSend();
	if (!connection) return unsent;
	try {
		if (!answerId) await pauseForOlderChats(signal);
		if (gone()) return skipped('cancelled');
		if (!answerId || !allowed.has(kindOf(question))) {
			const reply = await askFirst(question, connection, signal, gone);
			if (reply) return reply;
		}
	} catch (error) {
		console.warn('[timeline] A card could not be asked for', error instanceof Error ? error.name : 'unknown');
		return unsent;
	}

	const requestId = crypto.randomUUID();
	let safe: Safe | null;
	try {
		// The length is cut only after the check: half of a private detail would not be recognised.
		safe = await withoutPrivate(messages.filter((m) => m.content.trim()).slice(-MAX_MESSAGES), requestId);
	} catch (error) {
		// Only the kind of error: its text could hold words of the chat.
		console.warn('[timeline] The privacy check of a card did not finish', error instanceof Error ? error.name : 'unknown');
		return { status: 'failed', reason: 'privacy_check', retry: true, left: null };
	}
	if (!safe) return { status: 'failed', reason: 'privacy_check', retry: true, left: null };
	const sent = fitting(safe.messages);
	if (sent.length === 0) return skipped('no_text');
	if (gone()) return skipped('cancelled');

	try {
		const answer = await exchange(frameOf(question, requestId, sent, safe.receipt), safe.receipt.connection, signal);
		if (gone()) return skipped('cancelled');
		return answer ? remember(question, readReply(answer, chatId)) : { ...unsent, lost: true };
	} catch (error) {
		console.warn('[timeline] A card could not be asked for', error instanceof Error ? error.name : 'unknown');
		return unsent;
	}
}

/** What the server said about this account holds for the next questions too. */
function remember(question: CardQuestion, reply: CardReply): CardReply {
	if (reply.status === 'stopped') {
		if (reply.reason === 'account_limit' || reply.reason === 'older_chats_off') reached.set(kindOf(question), reply);
		else stopped = reply;
	}
	return reply;
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function readReply(body: unknown, chatId: string): CardReply {
	const unreadable: CardReply = { status: 'failed', reason: 'unreadable', retry: false, left: null };
	if (!isObject(body) || body.chat_id !== chatId) return unreadable;
	const left = typeof body.left === 'number' ? body.left : null;
	const reason = typeof body.reason === 'string' ? body.reason : 'unknown';
	switch (body.status) {
		case 'ready':
			if (typeof body.title !== 'string' || !body.title.trim()) return unreadable;
			return { status: 'ready', title: body.title, picture: isObject(body.picture) ? body.picture : null, left };
		case 'skipped':
		case 'stopped':
			return { status: body.status, reason, left };
		case 'failed':
			return { status: 'failed', reason, retry: body.retry === true, left };
		default:
			return unreadable;
	}
}
