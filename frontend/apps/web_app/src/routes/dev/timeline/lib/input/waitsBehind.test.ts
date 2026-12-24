// contract-test-file: tooling
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const stored = vi.hoisted(() => ({ messages: [] as { message_id: string; role: string }[] }));
vi.mock('@openmates/ui/src/services/db', () => ({ chatDB: { getMessagesForChat: async () => stored.messages } }));
vi.mock('../../../../../../../../packages/ui/src/services/workspaceCacheLifecycle', () => ({ registerWorkspaceCacheClear: () => undefined }));
// The real one, under the name the product file asks for.
vi.mock('@openmates/ui/src/services/personalChatTurnBarrier', () =>
	import('../../../../../../../../packages/ui/src/services/personalChatTurnBarrier')
);

import {
	admitPersonalChatTurn,
	awaitPersonalChatPredecessor,
	clearPersonalChatTurnBarriers,
	failPersonalChatTurn,
	reservePersonalChatTurn
} from '@openmates/ui/src/services/personalChatTurnBarrier';
import { waitAtMost } from './waitsBehind';

const CHAT = 'chat';

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, 'warn').mockImplementation(() => undefined);
	stored.messages = [
		{ message_id: 'first', role: 'user' },
		{ message_id: 'answer', role: 'assistant' },
		{ message_id: 'second', role: 'user' }
	];
});
afterEach(() => {
	clearPersonalChatTurnBarriers();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

/** The second message as the send path runs it: it waits for the first, then it would go out; refused, it gives up its own place too. */
function second() {
	const seen = { sent: 0, refused: 0 };
	const turn = reservePersonalChatTurn(CHAT, 'second');
	void awaitPersonalChatPredecessor(turn).then(
		() => void seen.sent++,
		(error: unknown) => {
			seen.refused++;
			failPersonalChatTurn(turn, error);
		}
	);
	return seen;
}

test('a message behind one that is never answered is refused in time, not sent', async () => {
	reservePersonalChatTurn(CHAT, 'first');
	const seen = second();
	waitAtMost(Date.now() + 30_000, CHAT, 'second');
	await vi.advanceTimersByTimeAsync(29_000);
	expect(seen).toEqual({ sent: 0, refused: 0 });
	await vi.advanceTimersByTimeAsync(1_000);
	expect(seen).toEqual({ sent: 0, refused: 1 });
});

test('the next try has nothing to wait for', async () => {
	reservePersonalChatTurn(CHAT, 'first');
	second();
	waitAtMost(Date.now(), CHAT, 'second');
	await vi.advanceTimersByTimeAsync(5_000);
	expect(await awaitPersonalChatPredecessor(reservePersonalChatTurn(CHAT, 'again'))).toBe(null);
});

test('a message that already went on is not refused afterwards', async () => {
	const first = reservePersonalChatTurn(CHAT, 'first');
	const seen = second();
	waitAtMost(Date.now(), CHAT, 'second');
	admitPersonalChatTurn(first, 1);
	await vi.advanceTimersByTimeAsync(5_000);
	expect(seen).toEqual({ sent: 1, refused: 0 });
});

test('called off, nothing is refused', async () => {
	reservePersonalChatTurn(CHAT, 'first');
	const seen = second();
	waitAtMost(Date.now(), CHAT, 'second')();
	await vi.advanceTimersByTimeAsync(60_000);
	expect(seen).toEqual({ sent: 0, refused: 0 });
});
