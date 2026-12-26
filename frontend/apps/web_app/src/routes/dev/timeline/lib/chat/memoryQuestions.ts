/**
 * Which stored question about using a memory still waits for an answer. The question and its answer are
 * system messages of the chat, so a question is found again after a reload and on another device.
 */
import { mergeMemoryRequests, parseMemoryRequest, type MemoryRequestContent } from '@openmates/ui/src/utils/appMemoryRequests';

type Stored = { id: string; role: string; content: string };

/** Memory questions that were closed here. Their stored answer lands a moment later; until then they would look open. */
export const closed = new Set<string>();

/** The user message a stored answer to a memory question belongs to; undefined when this is no such answer. */
function answeredBy(messages: Stored[], at: number): string | undefined {
	const { role, content } = messages[at];
	if (role !== 'system' || !content.includes('app_settings_memories_response')) return undefined;
	let value: { type?: unknown; user_message_id?: unknown } | null;
	try {
		value = JSON.parse(content);
	} catch {
		return undefined; // words that only mention it
	}
	if (value?.type !== 'app_settings_memories_response') return undefined;
	if (typeof value.user_message_id === 'string') return value.user_message_id;
	return messages.slice(0, at).findLast((m) => m.role === 'user')?.id;
}

/** The user messages whose memory question has a stored answer, given here or on another device. */
export function answeredMemory(messages: Stored[]): Set<string> {
	return new Set(messages.map((_, at) => answeredBy(messages, at)).filter((id): id is string => !!id));
}

/** The oldest stored memory question of a chat that still waits for an answer. */
export function waitingMemory(messages: Stored[]): MemoryRequestContent | null {
	const asked = new Map<string, MemoryRequestContent>();
	for (const m of messages) {
		const request = m.role === 'system' ? parseMemoryRequest(m.content, m.id) : null;
		if (!request) continue;
		const before = asked.get(request.user_message_id);
		asked.set(request.user_message_id, before?.request_id === request.request_id ? mergeMemoryRequests(before, request) : request);
	}
	const answered = answeredMemory(messages);
	return [...asked].find(([id, request]) => !answered.has(id) && !closed.has(request.request_id))?.[1] ?? null;
}
