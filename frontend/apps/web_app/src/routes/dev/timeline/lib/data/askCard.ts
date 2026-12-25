/**
 * Asks the server for the title and the picture of one new answer or one older chat
 * (`/v1/timeline/cards`). The only way a chat's text leaves this device for a card.
 *
 * Private details are replaced here, always, by the same two checks a message goes through before
 * it is sent; a caller cannot skip them and never has to do them itself. When a check cannot
 * finish, or the server names no version of the privacy settings, nothing leaves the device.
 *
 * One request runs at a time, for new answers and older chats together. Once the server says that
 * it makes no more cards for this account, nothing is asked again until the account changes. New
 * answers and older chats have a limit of their own: reaching one does not stop the other. Off
 * unless the web app was built with VITE_TIMELINE_CARDS=1.
 */
import { getApiUrl } from '@openmates/ui/src/config/api';
import { redactTextForRouting } from '@openmates/ui/src/components/enter_message/handlers/sendHandlers';
import { filterWithFreshPersonalPrivacy, freshPersonalPrivacyForSend } from '@openmates/ui/src/services/preparedPrivacyForSend';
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
	/** No more in this visit; with `account_limit` no more of this kind (new answers or older chats). */
	| { status: 'stopped'; reason: string; left: number | null };

/** Whether cards may be asked for at all. */
export const cardsSwitchedOn = (): boolean => import.meta.env.VITE_TIMELINE_CARDS === '1' && !usesProductionApi();

type Stopped = Extract<CardReply, { status: 'stopped' }>;
type Kind = 'new_answer' | 'older_chat';
const kindOf = (question: CardQuestion): Kind => (question.answerId ? 'new_answer' : 'older_chat');
/** Set once the server said that there are no more at all. */
let stopped: Stopped | null = null;
/** The kinds whose own limit is reached. */
const reached = new Map<Kind, Stopped>();
/** Changes with the account; what was asked for another one is dropped. */
let account = 0;
let running = new AbortController();
let queue: Promise<unknown> = Promise.resolve();

function begin(): void {
	account += 1;
	stopped = null;
	reached.clear();
	running.abort();
	running = new AbortController();
}
onAccountChange(begin, begin);

const stop = (reason: string): CardReply => (stopped = { status: 'stopped', reason, left: null });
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

/** The texts with every private detail replaced, and the version of the settings that decided it. */
async function withoutPrivate(messages: CardText[]): Promise<{ messages: CardText[]; generation: string } | null> {
	const checked: CardText[] = [];
	for (const { role, content } of messages) {
		const safe = await redactTextForRouting(content);
		if (safe === null) return null;
		checked.push({ role, content: safe });
	}
	// Asked last: the server compares this version again right before it uses the text.
	const receipt = await freshPersonalPrivacyForSend(crypto.randomUUID());
	if (!receipt.generation) return null;
	return {
		messages: checked.map(({ role, content }) => ({ role, content: filterWithFreshPersonalPrivacy(content, receipt).content })),
		generation: receipt.generation
	};
}

async function ask(question: CardQuestion, signal: AbortSignal, gone: () => boolean): Promise<CardReply> {
	const { chatId, answerId, messages, language, retry } = question;
	let safe: Awaited<ReturnType<typeof withoutPrivate>>;
	try {
		// The length is cut only after the check: half of a private detail would not be recognised.
		safe = await withoutPrivate(messages.filter((m) => m.content.trim()).slice(-MAX_MESSAGES));
	} catch (error) {
		// Only the kind of error: its text could hold words of the chat.
		console.warn('[timeline] The privacy check of a card did not finish', error instanceof Error ? error.name : 'unknown');
		return { status: 'failed', reason: 'privacy_check', retry: true, left: null };
	}
	if (!safe) return { status: 'failed', reason: 'privacy_check', retry: true, left: null };
	const sent = fitting(safe.messages);
	if (sent.length === 0) return skipped('no_text');
	if (gone()) return skipped('cancelled');

	let response: Response;
	let body: unknown;
	try {
		response = await fetch(`${getApiUrl()}/v1/timeline/cards`, {
			method: 'POST',
			credentials: 'include',
			headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
			body: JSON.stringify({
				request_id: crypto.randomUUID(),
				chat_id: chatId,
				...(answerId ? { answer_id: answerId } : {}),
				retry: retry === true,
				privacy_generation: safe.generation,
				language,
				messages: sent
			}),
			signal
		});
		if (response.status === 429) return { status: 'failed', reason: 'too_many_requests', retry: true, left: null };
		if ([401, 403].includes(response.status)) return stop('signed_out');
		// This server does not have the address.
		if ([404, 405].includes(response.status)) return stop('not_there');
		if (!response.ok) return { status: 'failed', reason: 'unavailable', retry: true, lost: true, left: null };
		body = await response.json();
	} catch (error) {
		if (gone()) return skipped('cancelled');
		console.warn('[timeline] A card could not be asked for', error instanceof Error ? error.name : 'unknown');
		return { status: 'failed', reason: 'unavailable', retry: true, lost: true, left: null };
	}
	const reply = readReply(body, chatId);
	if (reply.status === 'stopped') {
		if (reply.reason === 'account_limit') reached.set(kindOf(question), reply);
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
