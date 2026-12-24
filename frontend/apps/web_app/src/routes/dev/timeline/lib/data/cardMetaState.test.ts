/** Card details on the timeline: what is read, when a question is open, what is reported. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chat } from '@openmates/ui/src/types/chat';

const mocks = vi.hoisted(() => ({
	getMessageWindowForChat: vi.fn(),
	getKey: vi.fn(),
	decryptWithChatKey: vi.fn()
}));
vi.mock('@openmates/ui/src/services/db', () => ({
	chatDB: { getMessageWindowForChat: mocks.getMessageWindowForChat }
}));
vi.mock('@openmates/ui/src/services/encryption/ChatKeyManager', () => ({
	chatKeyManager: { getKey: mocks.getKey }
}));
vi.mock('@openmates/ui/src/services/encryption/MessageEncryptor', () => ({
	computeKeyFingerprint4Bytes: (key: Uint8Array) => key.slice(0, 4),
	decryptWithChatKey: mocks.decryptWithChatKey
}));

const ASKED_S = 1_800_000_000;
const ASKED_MS = ASKED_S * 1000;
const question = { heading: 'Which one?', text: 'Pick a logo', choices: [{ id: 'a', label: 'A' }] };
const asking = JSON.stringify({ v: 1, updatedAt: ASKED_MS, line: 'Three variants ready', question });

function chat(fields: Record<string, unknown> = {}): Chat {
	return {
		chat_id: 'chat-1',
		encrypted_card_meta: 'cipher',
		last_edited_overall_timestamp: ASKED_S - 5,
		...fields
	} as unknown as Chat;
}
const stored = (...messages: [role: string, created_at: number][]) =>
	mocks.getMessageWindowForChat.mockResolvedValue({
		messages: messages.map(([role, created_at]) => ({ role, created_at }))
	});

describe('readCardDetails', () => {
	let warn: ReturnType<typeof vi.spyOn>;
	let read: (chat: Chat) => Promise<unknown>;

	beforeEach(async () => {
		vi.resetModules(); // what was already reported is kept per page load
		vi.resetAllMocks();
		warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		mocks.getKey.mockResolvedValue(new Uint8Array(32).fill(1));
		mocks.decryptWithChatKey.mockResolvedValue(asking);
		stored(['user', ASKED_S - 20], ['assistant', ASKED_S - 5]);
		read = (await import('./cardMetaState')).readCardDetails;
	});

	// contract-test: tooling
	it('returns nothing and reads nothing for a chat without the field', async () => {
		expect(await read(chat({ encrypted_card_meta: undefined }))).toBeUndefined();
		expect(await read(chat({ encrypted_card_meta: null }))).toBeUndefined();
		expect(mocks.getKey).not.toHaveBeenCalled();
		expect(mocks.getMessageWindowForChat).not.toHaveBeenCalled();
		expect(warn).not.toHaveBeenCalled();
	});

	// contract-test: tooling
	it('keeps an open question', async () => {
		expect(await read(chat())).toMatchObject({ line: 'Three variants ready', question });
	});

	// contract-test: tooling
	it('leaves out a question the user has answered, and keeps the rest', async () => {
		stored(['assistant', ASKED_S - 5], ['user', ASKED_S + 30]);
		const details = await read(chat({ last_edited_overall_timestamp: ASKED_S + 30 }));
		expect(details).toMatchObject({ line: 'Three variants ready', question: undefined });
	});

	// contract-test: tooling
	it('does not claim an open question when newer messages are not on this device', async () => {
		const answeredElsewhere = chat({ last_edited_overall_timestamp: ASKED_S + 30 });
		expect(await read(answeredElsewhere)).toMatchObject({ question: undefined });
		stored();
		expect(await read(answeredElsewhere)).toMatchObject({ question: undefined });
	});

	// contract-test: tooling
	it('keeps the question without stored messages when nothing happened since', async () => {
		stored();
		expect(await read(chat())).toMatchObject({ question });
	});

	// contract-test: tooling
	it('accepts an asking answer stamped by a device clock that runs ahead', async () => {
		stored(['user', ASKED_S - 20], ['assistant', ASKED_S + 3]);
		expect(await read(chat({ last_edited_overall_timestamp: ASKED_S + 3 }))).toMatchObject({ question });
	});

	// contract-test: tooling
	it.each([
		['does not decrypt', null],
		['is not JSON', 'not json'],
		['has an unknown version', JSON.stringify({ v: 2, updatedAt: ASKED_MS, question })]
	])('leaves out details whose value %s and reports it once without the chat id', async (_, plain) => {
		mocks.decryptWithChatKey.mockResolvedValue(plain);
		expect(await read(chat())).toBeUndefined();
		expect(await read(chat())).toBeUndefined();
		expect(mocks.decryptWithChatKey).toHaveBeenCalledTimes(1);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0])).not.toContain('chat-1');
	});

	const doneMeans = [{ text: 'Three variants', checked: true }];
	const progress = { done: 1, total: 3 };
	const picture = { kind: 'image', embedId: 'embed-1' };

	// contract-test: tooling
	it('passes on every field of the right shape', async () => {
		const full = { v: 1, updatedAt: ASKED_MS, line: 'Ready', question, doneMeans, progress, picture };
		mocks.decryptWithChatKey.mockResolvedValue(JSON.stringify(full));
		expect(await read(chat())).toEqual(full);
		expect(warn).not.toHaveBeenCalled();
	});

	// contract-test: tooling
	it.each([
		['question', 'Which one?'],
		['question', { heading: 'Which one?', text: 'Pick a logo' }],
		['question', { ...question, choices: ['A'] }],
		['question', { ...question, choices: [{ id: 'a', label: 'A', action: 'unknown' }] }],
		['doneMeans', { text: 'Three variants', checked: true }],
		['doneMeans', [{ text: 'Three variants' }]],
		['progress', { done: 1 }],
		['progress', { done: 4, total: 3 }],
		['progress', { done: 0, total: 0 }],
		['picture', { kind: 'toString', embedId: 'embed-1' }],
		['line', 7]
	])('leaves out a %s of the wrong shape, keeps the rest and reports it once (%j)', async (name, bad) => {
		const good = { v: 1, updatedAt: ASKED_MS, line: 'Ready', question, doneMeans, progress, picture };
		mocks.decryptWithChatKey.mockResolvedValue(JSON.stringify({ ...good, [name]: bad }));
		const { [name]: _left, ...rest } = good as Record<string, unknown>;
		expect(await read(chat())).toEqual(rest);
		await read(chat());
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0])).toContain(name);
		expect(String(warn.mock.calls[0])).not.toContain('chat-1');
	});

	// contract-test: tooling
	it('tries again with a new value or another key', async () => {
		mocks.decryptWithChatKey.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
		expect(await read(chat())).toBeUndefined();
		mocks.getKey.mockResolvedValue(new Uint8Array(32).fill(2));
		expect(await read(chat())).toBeUndefined();
		expect(await read(chat({ encrypted_card_meta: 'cipher-2' }))).toMatchObject({ question });
	});

	// contract-test: tooling
	it('leaves the question out when the message history cannot be read', async () => {
		mocks.getMessageWindowForChat.mockRejectedValue(new Error('broken store'));
		expect(await read(chat())).toMatchObject({ line: 'Three variants ready', question: undefined });
		await read(chat());
		expect(warn).toHaveBeenCalledTimes(1);
	});

	// contract-test: tooling
	it('never rejects when the chat key cannot be looked up', async () => {
		mocks.getKey.mockRejectedValue(new Error('broken key store'));
		expect(await read(chat())).toBeUndefined();
	});
});
