/**
 * Before the text of a new answer leaves this device for a picture, the model on the device looks
 * through it for private details (askCard.ts). That takes seconds for a long answer, so the parts
 * that no longer change are looked through while the answer is still being written. This only starts
 * the check earlier: the finished text goes through the whole check, which reuses what the model
 * said about the very same words. Nothing leaves the device here except the question whether this
 * account gets pictures at all, which carries no text.
 */
import { get } from 'svelte/store';
import { locale } from 'svelte-i18n';
import { checkWindowsAhead } from '@openmates/ui/src/components/enter_message/services/webPIIDetectionService';
import type { AIMessageUpdatePayload } from '@openmates/ui/src/types/chat';
import { wordsOf } from '../card/result';
import { onAccountChange } from './accountScope';
import { answerText } from './answerText';
import { cardsAreMade, cardsSwitchedOn } from './askCard';
import { latestMessages } from './chatContent';
import { mayAsk } from './newAnswerPicture';

/** Answers that may be written at the same time. */
const AT_ONCE = 4;
/** The messages before each answer that is being written; undefined when no picture is asked for. */
const before = new Map<string, Promise<string[] | undefined>>();
onAccountChange(
	() => before.clear(),
	() => before.clear()
);

async function textsBefore(chatId: string, answerId: string): Promise<string[] | undefined> {
	if (!(await mayAsk(chatId))) return undefined;
	if (!(await cardsAreMade({ chatId, answerId, language: (get(locale) ?? 'en').split('-')[0] }))) return undefined;
	const messages = (await latestMessages(chatId))?.messages.filter(({ id, streaming }) => id !== answerId && !streaming);
	return messages && Promise.all(messages.map((message) => answerText(chatId, message)));
}

/** One more piece of an answer arrived. Never throws: the check of the finished text does not need this one. */
export async function checkAhead({ chat_id, message_id, full_content_so_far, is_final_chunk }: AIMessageUpdatePayload): Promise<void> {
	if (!cardsSwitchedOn() || typeof full_content_so_far !== 'string') return;
	try {
		let texts = before.get(message_id);
		if (!texts) {
			texts = textsBefore(chat_id, message_id);
			before.set(message_id, texts);
			if (before.size > AT_ONCE) before.delete([...before.keys()][0]);
		}
		const known = await texts;
		// Signed out, or another account, meanwhile.
		if (!known || before.get(message_id) !== texts) return;
		if (is_final_chunk) before.delete(message_id);
		await checkWindowsAhead(known, wordsOf(full_content_so_far));
	} catch (error) {
		// Only the kind of error: its text could hold words of the chat.
		console.warn('[timeline] An answer could not be checked early', error instanceof Error ? error.name : 'unknown');
	}
}
