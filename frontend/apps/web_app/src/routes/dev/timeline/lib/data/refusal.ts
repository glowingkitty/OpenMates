/**
 * What the server tells the person instead of an answer: no credits left, or the credits could not be
 * checked. The app stores it as its own note in the chat (`system`), like many notes that are not for
 * reading (calls, project changes, steps of the AI). Only its live event names the reason; a stored
 * row keeps nothing of it, and another device not even the state. So it is known by the server's own
 * sentences (chat_turn_setup_reads.py, preprocessor.py, stream_consumer.py). Any other note stays unseen.
 */
import { chatDB } from '@repo/ui';
import { hasCreditRejectionEvidence } from '@openmates/ui/src/utils/creditRejection';

type Row = { role: string; content?: unknown; created_at: number };

const SENTENCES = /\b(?:don['’]t|do not|does not) have enough credits\b|\bcredit(?:s| balance) could not be verified\b/i;
/** Newest rows of a chat among which the refusal is; a call leaves notes between them. */
const NEWEST = 4;

export function isRefusal(message: Pick<Row, 'role' | 'content'>): boolean {
	const { role, content } = message;
	// The app's notes for itself are written as JSON; words quoted in one of them are no refusal.
	if (role !== 'system' || typeof content !== 'string' || content.trimStart().startsWith('{')) return false;
	return SENTENCES.test(content) || hasCreditRejectionEvidence({ role, content });
}

/** The first sentence, short enough for a card, if the newest question of these messages was refused. */
export function refusalOf(messages: readonly Row[]): string | undefined {
	const refusal = messages.findLast(isRefusal);
	if (!refusal || messages.some((m) => (m.role === 'user' || m.role === 'assistant') && m.created_at > refusal.created_at)) return undefined;
	return String(refusal.content).trim().split(/(?<=[.!?])\s/)[0];
}

/** Why the newest question of a chat got no answer, from what is on this device. */
export async function readRefusal(chatId: string): Promise<string | undefined> {
	try {
		const { messages } = await chatDB.getMessageWindowForChat(chatId, { direction: 'latest', limit: NEWEST });
		return refusalOf([...messages].sort((a, b) => a.created_at - b.created_at));
	} catch (error) {
		// Only this line of one card is missing; its chat still says it.
		console.warn('[timeline] whether a question was refused could not be read:', error);
		return undefined;
	}
}
