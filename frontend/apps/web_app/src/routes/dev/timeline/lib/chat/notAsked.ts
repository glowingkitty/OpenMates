/**
 * A suggestion the person has already used is not offered again. The chat's stored suggestions belong
 * to the answer before until new ones arrive, and the model sometimes proposes the same words twice.
 */
const plain = (words: string): string => words.replace(/\s+/g, ' ').trim().toLowerCase();

/** The suggestions whose words do not already stand in the chat as a question. */
export function notAsked(suggestions: string[], messages: { role: string; content: string }[]): string[] {
	const asked = new Set(messages.filter((m) => m.role === 'user').map((m) => plain(m.content)));
	return suggestions.filter((words) => !asked.has(plain(words)));
}
