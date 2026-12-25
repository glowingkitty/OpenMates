/**
 * The person's first message as a card's bubble shows it. The list of chats (cards.svelte.ts) reads
 * it with a chat that has just begun, the card pictures (cardPictures.svelte.ts) with every other
 * one: both here, so the words on a card never change from one to the other.
 */
import { wordsOf } from '../card/result';
import { ownMessages } from './chatContent';

/** Three lines of a bubble are far less; the rest of a long message is never kept for a card. */
const MESSAGE_CHARS = 400;

/** The first of the person's messages that has words, short enough for a card. */
export const firstOf = (messages: string[]): string => (messages.map(wordsOf).find(Boolean) ?? '').slice(0, MESSAGE_CHARS);

/** The words of the first message, or '' while this device does not hold the beginning of the chat. */
export async function firstMessage(chatId: string): Promise<string> {
	const { messages, whole } = await ownMessages(chatId);
	return whole ? firstOf(messages) : '';
}
