// contract-test-file: tooling
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({
	stored: new Map<string, { chat_id: string; role: string }>(),
	heard: new Map<string, (payload: unknown) => void>()
}));
vi.mock('@openmates/ui/src/services/db', () => ({ chatDB: { getMessage: async (id: string) => h.stored.get(id) ?? null } }));
vi.mock('@openmates/ui/src/services/websocketService', () => ({
	webSocketService: {
		on: (type: string, handler: (payload: unknown) => void) => void h.heard.set(type, handler),
		addEventListener: () => undefined
	}
}));
vi.mock('../../../../../../../../packages/ui/src/services/workspaceCacheLifecycle', () => ({ registerWorkspaceCacheClear: () => undefined }));
vi.mock('@openmates/ui/src/services/personalChatTurnBarrier', () =>
	import('../../../../../../../../packages/ui/src/services/personalChatTurnBarrier')
);

import {
	awaitPersonalChatPredecessor,
	clearPersonalChatTurnBarriers,
	markPersonalChatReplyEnded,
	reservePersonalChatTurn
} from '@openmates/ui/src/services/personalChatTurnBarrier';
import './finishedBefore';

const CHAT = 'chat';
const CONFIRMED = {
	chat_id: CHAT, message_id: 'first', turn_already_completed: true, assistant_message_id: 'answer', new_messages_v: 24
};
const hear = (payload: unknown): void => h.heard.get('chat_message_confirmed')?.(payload);

/** The next message as the send path runs it: the version it would go out with, or nothing while it waits. */
function next() {
	const seen: { version: number | null | undefined; refused: unknown } = { version: undefined, refused: undefined };
	void awaitPersonalChatPredecessor(reservePersonalChatTurn(CHAT, 'second')).then(
		(v) => void (seen.version = v),
		(error: unknown) => void (seen.refused = error)
	);
	return seen;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, 'info').mockImplementation(() => undefined);
	h.stored.clear();
	h.stored.set('answer', { chat_id: CHAT, role: 'assistant' });
	reservePersonalChatTurn(CHAT, 'first');
});
afterEach(() => {
	clearPersonalChatTurnBarriers();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

test('the next message goes out once the server says the earlier one was answered', async () => {
	const seen = next();
	await vi.advanceTimersByTimeAsync(5_000);
	expect(seen.version).toBe(undefined);
	hear(CONFIRMED);
	markPersonalChatReplyEnded(CHAT, 'first');
	await vi.advanceTimersByTimeAsync(0);
	expect(seen.version).toBe(24);
});

test('a message typed after that news goes out as well', async () => {
	hear(CONFIRMED);
	markPersonalChatReplyEnded(CHAT, 'first');
	await vi.advanceTimersByTimeAsync(0);
	const seen = next();
	await vi.advanceTimersByTimeAsync(0);
	expect(seen.version).toBe(24);
});

test('it waits until the answer is on this device', async () => {
	h.stored.clear();
	const seen = next();
	hear(CONFIRMED);
	await vi.advanceTimersByTimeAsync(2_000);
	expect(seen.version).toBe(undefined);
	h.stored.set('answer', { chat_id: CHAT, role: 'assistant' });
	await vi.advanceTimersByTimeAsync(100);
	expect(seen.version).toBe(24);
});

test.each([
	['an ordinary confirmation', { ...CONFIRMED, turn_already_completed: undefined }],
	['no stored answer named', { ...CONFIRMED, assistant_message_id: undefined }],
	['another chat', { ...CONFIRMED, chat_id: 'other' }],
	['another message', { ...CONFIRMED, message_id: 'other' }]
])('nothing is let go: %s', async (_, payload) => {
	const seen = next();
	hear(payload);
	await vi.advanceTimersByTimeAsync(31_000);
	expect(seen).toEqual({ version: undefined, refused: undefined });
});
