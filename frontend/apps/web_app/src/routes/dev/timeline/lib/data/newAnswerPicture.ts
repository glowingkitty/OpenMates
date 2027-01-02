/**
 * The picture of an answer that has just been written: its text is sent once to the server, private
 * details replaced (askCard.ts), and what comes back is checked and kept encrypted on this device
 * with the answer it belongs to (pictureStore.ts). The card shows the question until then, and the
 * beginning of the answer when nothing comes. Another device does not get the picture, and it does
 * not have it made a second time either: that costs again (sentAnswers.ts).
 *
 * Only for a person's own ordinary chats that are not shared, and only for answers written since
 * this page was opened; older ones are asked for in olderPicture.ts. Nothing is
 * kept of an answer that was deleted or changed, or that is no longer the last one, meanwhile.
 */
import { localAgentOf, pictureOfLocalAgent } from '@openmates/ui/src/services/localAgentChat';
import { get } from 'svelte/store';
import { locale } from 'svelte-i18n';
import { chatDB } from '@openmates/ui/src/services/db';
import { checkedPicture } from '../pictures/info/checked';
import type { InfoPicture } from '../pictures/info/types';
import { isAgentAnswer } from './agentAnswer';
import { answerText } from './answerText';
import { askCard, cardsSwitchedOn, type CardQuestion, type CardReply } from './askCard';
import type { LatestMessage } from './chatContent';
import { withNames } from './hiddenNames';
import { keepPicture, keptPicture, mayKeep } from './pictureStore';
import { markDone, markSent, sentState } from './sentAnswers';

/** The clocks of the server and this device may differ by this much. */
const CLOCKS_S = 60;
const opened = Date.now() / 1000;
/** After this long the card no longer waits. */
const LONGEST_MS = 60_000;
/** Before it is asked for again. */
const PAUSE_MS = 2000;
/** Newest rows of a chat among which its last message is. */
const NEWEST = 4;
/** What stands for a private detail, such as "[EMAIL_1_abc]"; see piiDetectionService.ts. */
const STAND_IN = /\[[A-Z][A-Z0-9_]*_\d+(?:_[^\]\s]*)?\]/;

/** Answers that were asked for on this page. */
const asked = new Set<string>();

type Answer = LatestMessage & { id: string };

/** The newest finished answer, when it ends the chat. */
export function lastAnswer(messages: LatestMessage[]): Answer | undefined {
	const last = messages.at(-1);
	return last?.role === 'assistant' && !last.streaming && last.id ? { ...last, id: last.id } : undefined;
}

/** Another page or device of the person has it made now. */
const isRunning = (reply: CardReply): boolean => reply.status === 'skipped' && reply.reason === 'running';
/** The request left this device and no result came back. */
const isLost = (reply: CardReply): boolean => reply.status === 'failed' && !!reply.lost;
/**
 * Asking again makes the picture anew, and it is paid for again. Worth it when it failed, or when it
 * was made for this device (`mine`) and never arrived here; not when another device has it.
 */
const worthAnother = (reply: CardReply, mine: boolean): boolean =>
	(reply.status === 'failed' && reply.retry) || (mine && reply.status === 'skipped' && reply.reason === 'already_done');

/** Whether the chat may be asked for at all, as far as this device knows; the server checks again. */
export async function mayAsk(chatId: string): Promise<boolean> {
	const chat = await chatDB.getChat(chatId);
	return mayKeep(chat) && !chat?.is_shared;
}

/** The answer still ends the chat, with the same words. */
export async function stillThere(chatId: string, answer: LatestMessage): Promise<boolean> {
	const { messages } = await chatDB.getMessageWindowForChat(chatId, { direction: 'latest', limit: NEWEST });
	// A note of the app, as after a call, is no message.
	const last = [...messages].sort((a, b) => a.created_at - b.created_at).findLast((m) => m.role !== 'system');
	return last?.message_id === answer.id && last?.content === answer.content && (await mayAsk(chatId));
}

/** This device has the picture of the answer. */
const isKept = async (chatId: string, answer: LatestMessage): Promise<boolean> => (await keptPicture(chatId, 0))?.picture.answer === answer.id;

/** The pictures that are on their way, by the answer. */
const underWay = new Map<string, Promise<boolean>>();

/**
 * The picture of the answer `messages` ends with, while it is on its way: true once it is kept, false
 * when none comes; then the caller looks at the chat again. Undefined when none is asked for, and when
 * the asking is over. `names` puts back what was hidden, for this device only.
 */
export function answerPictureComing(chatId: string, messages: LatestMessage[], names: (text: string) => string, tint: string): Promise<boolean> | undefined {
	const answer = lastAnswer(messages);
	// The switch is for the picture service; an agent brings its own picture.
	if (!answer?.id || !(cardsSwitchedOn() || isAgentAnswer(answer.id)) || (answer.at ?? 0) < opened - CLOCKS_S) return undefined;
	const { id } = answer;
	if (asked.has(id)) return underWay.get(id);
	asked.add(id);
	const coming = fetchAnswerPicture(chatId, answer, messages, names, tint).finally(() => underWay.delete(id));
	underWay.set(id, coming);
	return coming;
}

/** How often the agent's own picture was used and how often the service was asked; numbers only, on this device. */
function countAgentPicture(from: 'own' | 'service'): void {
	const key = `openmates.localAgents.pictures.${from}`;
	localStorage.setItem(key, String(Number(localStorage.getItem(key) ?? 0) + 1));
}

async function fetchAnswerPicture(chatId: string, answer: Answer, messages: LatestMessage[], names: (text: string) => string, tint: string): Promise<boolean> {
	if (!(await mayAsk(chatId))) return false;

	const question: CardQuestion = {
		chatId,
		answerId: answer.id,
		messages: await Promise.all(messages.map(async (message) => ({ role: message.role, content: await answerText(chatId, message) }))),
		language: (get(locale) ?? 'en').split('-')[0]
	};
	// An agent on the person's own computer writes the picture with its answer. Only when that is
	// missing or refused, the picture service is asked like for every other chat.
	const own = await pictureOfLocalAgent(chatId, question.language).catch((error: unknown) => {
		console.warn('[timeline] reading the picture of the agent failed', error instanceof Error ? error.message : 'unknown');
		return null;
	});
	if (own && (await keepReply(chatId, answer, { status: 'ready', picture: own } as CardReply, names, tint))) {
		countAgentPicture('own');
		return true;
	}
	if (!cardsSwitchedOn()) return false;
	if (await localAgentOf(chatId)) countAgentPicture('service');
	// Signing out ends the request by itself (askCard.ts).
	const signal = AbortSignal.timeout(LONGEST_MS);
	/** This device sent the answer, now or before a reload, and got nothing back. */
	let mine = sentState(answer.id) === 'sent';
	const send = async (retry?: boolean): Promise<CardReply | undefined> => {
		markSent(answer.id, retry ? 'again' : 'sent');
		const reply = await askCard(retry === undefined ? question : { ...question, retry }, signal);
		mine ||= !!reply && isLost(reply);
		return reply;
	};
	let reply = await send();
	while (reply && (isRunning(reply) || (worthAnother(reply, mine) && sentState(answer.id) !== 'again'))) {
		const retry = !isRunning(reply);
		// Another device has it made; closing this page now loses nothing of its own.
		if (!retry && !mine) markDone(answer.id);
		await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
		if (signal.aborted || !(await stillThere(chatId, answer))) return false;
		// Another tab of this device may have got it meanwhile.
		if (await isKept(chatId, answer)) return true;
		reply = await send(retry);
	}
	const kept = await keepReply(chatId, answer, reply, names, tint);
	// Without a reply, or with a lost one, the picture may still be made for this device.
	if (reply && !isLost(reply)) markDone(answer.id);
	return kept;
}

/** Checks what came back and keeps it; false when there is no picture. */
export async function keepReply(chatId: string, answer: Answer, reply: CardReply | undefined, names: (text: string) => string, tint: string): Promise<boolean> {
	if (reply?.status !== 'ready' || !reply.picture) return false;
	const info = checkedPicture(reply.picture);
	if (!info) {
		console.warn('[timeline] The picture of an answer was not as described');
		return false;
	}
	const named = withNames({ ...info }, names) as unknown as InfoPicture;
	// A detail that was hidden only for this request has no name to put back.
	if (STAND_IN.test(JSON.stringify(named)) || !(await stillThere(chatId, answer))) return false;
	const version = Number((await chatDB.getChat(chatId))?.messages_v ?? 0);
	if (version <= 0) return false;
	await keepPicture(chatId, version, { drawn: { layout: 'results', info: named }, answer: answer.id, answerAt: answer.at, tint });
	return true;
}
