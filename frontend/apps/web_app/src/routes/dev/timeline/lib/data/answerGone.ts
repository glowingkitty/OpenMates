/**
 * Whether the answer a picture was asked for has really been deleted. That it is missing on this
 * device says nothing: right after a reload, or before the sync has brought it, it is not here yet.
 * Only the server's own page of the chat decides, and only when it reaches back to that answer and
 * is old enough for every answer to have been stored. In every other case the picture stays.
 */
import { chatDB } from '@repo/ui';
import type { Message } from '@repo/ui';
import { newestMessages, queued } from './chatContent';
import type { KeptPicture } from './pictureStore';

/** Rows of the chat the server is asked for. */
const PAGE = 30;
/** A new answer is stored on the server within this time. */
const STORED_S = 600;
/** The same answer under another id was written at the same time. */
const SAME_S = 2;

type Asked = Pick<KeptPicture, 'answer' | 'answerAt'>;

/** The answer was written after the one the picture belongs to, which may be missing here. */
export const isLater = (asked: Asked, message: { id?: string; at?: number } | undefined): boolean =>
	!!message && message.id !== asked.answer && (asked.answerAt === undefined || (message.at ?? 0) > asked.answerAt + SAME_S);

/** What a page of the chat says; `now` in seconds. */
export function missesAnswer(asked: Asked, page: { messages: Pick<Message, 'message_id' | 'role' | 'created_at'>[]; hasOlder: boolean }, now: number): boolean {
	const times = page.messages.map((m) => m.created_at);
	if (times.length === 0 || Math.max(...times) > now - STORED_S) return false;
	const { answer, answerAt } = asked;
	if (page.messages.some((m) => m.message_id === answer || (m.role === 'assistant' && answerAt !== undefined && Math.abs(m.created_at - answerAt) <= SAME_S))) return false;
	return !page.hasOlder || (answerAt !== undefined && Math.min(...times) < answerAt);
}

export async function answerGone(chatId: string, asked: Asked): Promise<boolean> {
	if (!asked.answer || (await chatDB.getMessage(asked.answer))) return false;
	try {
		const page = await queued(() => newestMessages(chatId, PAGE, false));
		return !!page && missesAnswer(asked, page, Date.now() / 1000);
	} catch (error) {
		console.warn('[timeline] It could not be checked whether an answer is still there; its picture stays', error);
		return false;
	}
}
