/**
 * The scenes of "Follow one message", all produced by the app's own functions: the real find and replace,
 * a fixed invented answer that holds the real placeholder, the restored text, and the stored form.
 */
import { findPrivate, partsOfPlaceholders, restorePIIInText, type Found, type Part } from './detect';

export const SENTENCE = 'Tell anna@wolf.de that I am ten minutes late';

export interface Scenes {
	sentence: string;
	found: Found;
	/** What the model receives. */
	sent: string;
	/** The invented answer as the model writes it, with the placeholder. */
	answer: string;
	answerParts: Part[];
	/** The answer as the person reads it, restored by the app's own function. */
	restored: string;
}

export async function messageScenes(): Promise<Scenes> {
	const found = await findPrivate(SENTENCE);
	const [first] = found.matches;
	const who = first ? first.placeholder : 'the address';
	const answer = `Done. I wrote to ${who} that you are ten minutes late.`;
	return {
		sentence: SENTENCE,
		found,
		sent: found.sent,
		answer,
		answerParts: partsOfPlaceholders(answer, found.mappings),
		restored: restorePIIInText(answer, found.mappings)
	};
}

/** The sentence as the server keeps it: encrypted with a fresh random chat key by the app's own function. */
export async function lockedText(text: string): Promise<string> {
	const { _generateChatKeyInternal, encryptWithChatKey } = await import('@openmates/ui/src/services/encryption/MessageEncryptor');
	return encryptWithChatKey(text, _generateChatKeyInternal());
}
