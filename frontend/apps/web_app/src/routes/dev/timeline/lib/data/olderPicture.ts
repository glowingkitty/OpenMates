/**
 * The picture of an answer from before this page was opened. When its card comes near the view and
 * the answer has nothing of its own to show, the chat is sent once, private details replaced
 * (askCard.ts), one chat after the other. The card stays as it is until the picture is kept with its
 * answer (pictureStore.ts), and also when none comes.
 *
 * Only for accounts that the server lists for older chats; for any other nothing of a chat is sent
 * or even read. Which chats may be sent at all is decided in olderChoice.ts. The server pays for each
 * chat once and only for the newest ones. A chat of which no result arrived is asked for once more at
 * a later visit; when it was paid already, the server says so and the card stays as it is.
 */
import { get } from 'svelte/store';
import { locale } from 'svelte-i18n';
import { chatDB } from '@openmates/ui/src/services/db';
import { webSocketService } from '@openmates/ui/src/services/websocketService';
import { onAccountChange } from './accountScope';
import { answerText } from './answerText';
import { askCard, cardsSwitchedOn, olderCardsAreMade, type CardReply } from './askCard';
import type { LatestMessage } from './chatContent';
import { keepReply, lastAnswer, stillThere } from './newAnswerPicture';
import { isOrdinary, surelyNotShared, textsOf } from './olderChoice';
import { markDone, markNone, markSent, sentState } from './sentAnswers';

/** So often the server is asked whether it makes them; a shared chat says nothing about the account. */
const LOOKS = 3;

/** Whether the server makes them for this account; null until it said so. */
let made: boolean | null = null;
let looks = 0;
let looking = false;
/** The chat to ask about as soon as there is a connection; after a reload the cards are there before it. */
let unasked: string | null = null;
/** The chats that were asked for on this page. */
let asked = new Set<string>();
/** When the newest chat was last used that the server refused as too old; nothing older is sent. */
let tooOld = -Infinity;
/** One chat at a time, the reading too. */
let queue: Promise<unknown> = Promise.resolve();
let running = new AbortController();
const listeners = new Set<() => void>();

function begin(): void {
	running.abort();
	running = new AbortController();
	made = null;
	looks = 0;
	looking = false;
	unasked = null;
	asked = new Set();
	tooOld = -Infinity;
	queue = Promise.resolve();
}
onAccountChange(begin, begin);
webSocketService.addEventListener('open', () => {
	if (unasked && made === null) void look(unasked);
});

/** Calls back once it is known that the server makes pictures of older chats for this account. */
export const onOlderMade = (run: () => void): void => void listeners.add(run);

const language = (): string => (get(locale) ?? 'en').split('-')[0];

/** Whether a picture may still be asked for this chat. The first call asks the server, without any text. */
export function olderWanted(chatId: string): boolean {
	if (!cardsSwitchedOn() || made === false || asked.has(chatId)) return false;
	const state = sentState(chatId);
	// Nothing came of it, or it was sent twice already.
	if (state === 'none' || state === 'again') return false;
	if (made === null) void look(chatId);
	return made === true;
}

async function look(chatId: string): Promise<void> {
	if (looking || looks === LOOKS) return;
	// Nothing can be asked yet, so this is not one of the looks.
	unasked = webSocketService.getConnectionForSend() ? null : chatId;
	if (unasked) return;
	looking = true;
	looks += 1;
	const { signal } = running;
	try {
		const answer = await olderCardsAreMade(chatId, language());
		if (signal.aborted) return;
		made = answer;
		if (made) for (const run of listeners) run();
	} catch (error) {
		console.warn('[timeline] Pictures of older chats could not be asked for', error instanceof Error ? error.name : 'unknown');
	} finally {
		if (!signal.aborted) looking = false;
	}
}

/**
 * The picture of the older answer `messages` ends with, while it is on its way; it always ends, then
 * the caller looks at the chat again. Undefined when none is asked for. `near` tells at its turn
 * whether its card is still near the view: what was only scrolled past is not paid for.
 */
export function olderPictureComing(chatId: string, messages: LatestMessage[], near: () => boolean, names: (text: string) => string, tint: string): Promise<boolean> | undefined {
	const answer = lastAnswer(messages);
	if (!answer || !olderWanted(chatId)) return undefined;
	asked.add(chatId);
	const mine = asked;
	const { signal } = running;
	const coming = queue.then(async () => {
		if (signal.aborted || made !== true) return false;
		if (!near()) {
			mine.delete(chatId);
			return false;
		}
		return fetchPicture(chatId, answer, names, tint, signal);
	});
	queue = coming.catch(() => undefined);
	return coming;
}

async function fetchPicture(chatId: string, answer: NonNullable<ReturnType<typeof lastAnswer>>, names: (text: string) => string, tint: string, signal: AbortSignal): Promise<boolean> {
	const chat = await chatDB.getChat(chatId);
	if (!chat || !(chat.last_edited_overall_timestamp > tooOld) || !(await isOrdinary(chat))) return false;
	const choice = await textsOf(chat, signal);
	if (!choice || choice === 'later' || signal.aborted) return false;
	if (choice === 'never') {
		markNone(chatId);
		return false;
	}
	// A table of the answer belongs to its words.
	const messages = [...choice.texts.slice(0, -1), { role: answer.role, content: await answerText(chatId, answer) }];
	// Asked last: while its messages were read it may have been shared, hidden or continued.
	if (!(await surelyNotShared(chatId, signal)) || !(await isOrdinary(await chatDB.getChat(chatId))) || !(await stillThere(chatId, answer)) || signal.aborted) return false;
	markSent(chatId, sentState(chatId) === 'sent' ? 'again' : 'sent');
	const reply = await askCard({ chatId, messages, language: language() }, signal);
	if (!reply || signal.aborted) return false;
	if (reply.status === 'skipped' && reply.reason === 'not_newest') tooOld = Math.max(tooOld, chat.last_edited_overall_timestamp);
	const kept = await keepReply(chatId, answer, reply, names, tint);
	if (!kept) settle(chatId, reply);
	return kept;
}

/** Remembers what a reply without a picture means for the next visit. */
function settle(chatId: string, reply: CardReply): void {
	if (reply.status === 'stopped') made = false;
	const over = reply.status === 'ready' || (reply.status === 'skipped' && reply.reason !== 'running') || (reply.status === 'failed' && !reply.retry);
	if (over) markNone(chatId);
	// Nothing was sent, so nothing was paid for; anything else that failed may be sent once more.
	else if (reply.status === 'stopped' || (reply.status === 'failed' && !reply.lost && reply.reason !== 'model')) markDone(chatId);
}
