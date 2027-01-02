/**
 * An answer that stops to ask for a permission is never finished: once the person has decided, the
 * server writes the whole answer as another message to the same question. The begun one is stored
 * nowhere, and without this it would stay below the answer and look as if work still went on.
 */
export interface Begun {
	id: string;
	role: string;
	answerTo?: string;
	streaming: boolean;
}

/** The begun answers to this question that the arriving one takes the place of. */
export function leftBehind(messages: readonly Begun[], arriving: string, question: string | undefined): string[] {
	if (!question) return [];
	return messages.filter((m) => m.role === 'assistant' && m.streaming && m.id !== arriving && m.answerTo === question).map((m) => m.id);
}
