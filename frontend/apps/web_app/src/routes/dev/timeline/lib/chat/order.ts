/**
 * The order of the messages in an opened chat: by time, but an answer never stands above the question
 * it answers. When the app sends a question again it can give it a new time on this device, while the
 * server has already dated the answer by the time it took the question at first. The question then looks
 * younger than its own answer until this chat is read from the server again.
 */
interface Placed {
	id: string;
	role: string;
	createdAt: number;
	/** The question an answer belongs to, where it is known. */
	answerTo?: string;
}

export function inOrder<T extends Placed>(messages: T[]): T[] {
	const list = [...messages].sort((a, b) => a.createdAt - b.createdAt);
	const answers = list.filter((m) => m.role === 'assistant' && m.answerTo);
	for (const answer of answers) {
		const at = list.indexOf(answer);
		const from = list.findIndex((m) => m.id === answer.answerTo);
		if (from > at) list.splice(at, 0, ...list.splice(from, 1));
	}
	return list;
}
