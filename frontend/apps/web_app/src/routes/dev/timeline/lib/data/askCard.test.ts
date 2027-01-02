// contract-test-file: tooling
/** What leaves the device for a card: never a private detail, nothing while switched off, one at a time. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Frame = Record<string, unknown> & { request_id: string; messages: { content: string }[] };
const h = vi.hoisted(() => ({
	redact: vi.fn(),
	fresh: vi.fn(),
	filter: vi.fn(),
	production: vi.fn(() => false),
	accountChanged: { run: (): void => undefined },
	send: vi.fn(),
	connection: { now: {} as object | null },
	handlers: new Set<(payload: unknown) => void>(),
	closed: new Set<() => void>()
}));
vi.mock('@openmates/ui/src/services/websocketService', () => ({
	webSocketService: {
		getConnectionForSend: () => h.connection.now,
		sendMessage: h.send,
		on: (_: string, handler: (payload: unknown) => void) => h.handlers.add(handler),
		off: (_: string, handler: (payload: unknown) => void) => h.handlers.delete(handler),
		addEventListener: (_: string, end: () => void) => h.closed.add(end),
		removeEventListener: (_: string, end: () => void) => h.closed.delete(end)
	}
}));
vi.mock('@openmates/ui/src/components/enter_message/handlers/sendHandlers', () => ({ redactTextForRouting: h.redact }));
vi.mock('@openmates/ui/src/services/preparedPrivacyForSend', () => ({
	freshPersonalPrivacyForSend: h.fresh,
	filterWithFreshPersonalPrivacy: h.filter
}));
vi.mock('../shell/environment', () => ({ usesProductionApi: h.production }));
vi.mock('./accountScope', () => ({ onAccountChange: (forget: () => void) => void (h.accountChanged.run = forget) }));

import { askCard, cardsAreMade, MAX_CHARACTERS, MAX_MESSAGES, olderCardsAreMade, OLDER_CHAT_PAUSE_MS, type CardQuestion } from './askCard';

const CHAT = '11111111-1111-4111-8111-111111111111';
const ANSWER = '22222222-2222-4222-8222-222222222222';
const question = (over: Partial<CardQuestion> = {}): CardQuestion => ({
	chatId: CHAT,
	answerId: ANSWER,
	language: 'en',
	messages: [
		{ role: 'user', content: 'Write to Ada Example, Sample Street 5' },
		{ role: 'assistant', content: 'Ada Example gets the letter.' }
	],
	...over
});
const never = new AbortController().signal;
/** The questions with text; the first question of an account has none. */
const sent: Frame[] = [];
let first: Record<string, unknown> | null;
let answer: Record<string, unknown> | null;
const arrive = (frame: Frame, body: Record<string, unknown>): void =>
	h.handlers.forEach((handler) => handler({ request_id: frame.request_id, chat_id: CHAT, left: 3, ...body }));
const answers = (body: Record<string, unknown>): void => void (answer = body);

beforeEach(() => {
	vi.clearAllMocks();
	h.accountChanged.run();
	vi.stubEnv('VITE_TIMELINE_CARDS', '1');
	h.production.mockReturnValue(false);
	h.connection.now = {};
	h.redact.mockImplementation(async (text: string) => text.replaceAll('Ada Example', '[NAME_1]'));
	h.fresh.mockImplementation(async (turnId: string) => ({ turnId, generation: '7', receiptId: 'receipt', connection: h.connection.now }));
	h.filter.mockImplementation((text: string) => ({ content: text.replaceAll('Sample Street 5', '[ADDRESS_1]') }));
	sent.length = 0;
	first = { status: 'skipped', reason: 'no_text' };
	answers({ status: 'ready', title: 'A letter', picture: { template: 'fact' } });
	h.send.mockImplementation(async (type: string, frame: Frame) => {
		expect(type).toBe('timeline_card_get');
		const body = frame.messages.length ? answer : first;
		if (frame.messages.length) sent.push(frame);
		if (body) queueMicrotask(() => arrive(frame, body));
	});
});
afterEach(() => {
	vi.useRealTimers();
	expect(h.handlers.size + h.closed.size).toBe(0);
});

describe('what leaves the device', () => {
	it('is sent with every private detail replaced by both checks', async () => {
		expect(await askCard(question(), never)).toEqual({ status: 'ready', title: 'A letter', picture: { template: 'fact' }, left: 3 });
		expect(h.fresh).toHaveBeenCalledWith(sent[0].request_id);
		expect(sent[0]).toMatchObject({
			turn_id: sent[0].request_id,
			privacy_receipt_id: 'receipt',
			chat_id: CHAT,
			answer_id: ANSWER,
			retry: false,
			privacy_generation: '7',
			messages: [
				{ role: 'user', content: 'Write to [NAME_1], [ADDRESS_1]' },
				{ role: 'assistant', content: '[NAME_1] gets the letter.' }
			]
		});
		expect(JSON.stringify(h.send.mock.calls)).not.toMatch(/Ada|Sample Street/);
	});

	it.each([
		['the settings are still loading', () => h.redact.mockResolvedValue(null)],
		['the check fails', () => h.redact.mockRejectedValue(new Error('Ada Example'))],
		['the server names no version of the settings', () => h.fresh.mockResolvedValue({ generation: null, receiptId: 'receipt' })],
		['the server gives no receipt', () => h.fresh.mockResolvedValue({ generation: '7', receiptId: null })],
		['the settings changed during the check', () => h.filter.mockImplementation(() => { throw new Error('changed'); })]
	])('is nothing when %s', async (_, arrange) => {
		const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		arrange();
		expect(await askCard(question(), never)).toMatchObject({ status: 'failed', reason: 'privacy_check' });
		expect(sent).toHaveLength(0);
		expect(JSON.stringify(warned.mock.calls)).not.toContain('Ada');
	});

	it('is nothing while switched off or against production', async () => {
		vi.stubEnv('VITE_TIMELINE_CARDS', '');
		expect(await askCard(question(), never)).toMatchObject({ status: 'stopped', reason: 'switched_off' });
		vi.stubEnv('VITE_TIMELINE_CARDS', '1');
		h.production.mockReturnValue(true);
		expect(await askCard(question(), never)).toMatchObject({ status: 'stopped', reason: 'switched_off' });
		expect(h.redact).not.toHaveBeenCalled();
		expect(h.send).not.toHaveBeenCalled();
	});

	it.each([
		['the account is not on the list', { status: 'stopped', reason: 'switched_off' }, 'switched_off'],
		['the chat is shared', { status: 'skipped', reason: 'not_allowed' }, 'not_allowed']
	])('is no text at all when %s', async (_, body, reason) => {
		first = body;
		expect(await askCard(question(), never)).toMatchObject({ reason });
		expect(h.redact).not.toHaveBeenCalled();
		expect(sent).toHaveLength(0);
	});

	it.each([
		['makes them', { status: 'skipped', reason: 'no_text' }, true],
		['makes only new answers', { status: 'stopped', reason: 'older_chats_off' }, false],
		['makes them, but not of this one', { status: 'skipped', reason: 'not_newest' }, true],
		['makes them, and this one is paid', { status: 'skipped', reason: 'already_done' }, true],
		['refuses this chat', { status: 'skipped', reason: 'not_allowed' }, null]
	])('is no text when older chats are asked about and the server %s', async (_, body, made) => {
		first = body;
		expect(await olderCardsAreMade(CHAT, 'en')).toBe(made);
		expect(h.send.mock.calls[0][1]).toMatchObject({ chat_id: CHAT, messages: [] });
		expect(h.send.mock.calls[0][1]).not.toHaveProperty('answer_id');
		expect(sent).toHaveLength(0);
	});

	it('stays within the limits of the server and keeps the newest', async () => {
		const many = Array.from({ length: 20 }, (_, i) => ({ role: 'user' as const, content: `message ${i}` }));
		await askCard(question({ messages: many }), never);
		expect(sent[0].messages).toHaveLength(MAX_MESSAGES);
		expect(sent[0].messages.at(-1)?.content).toBe('message 19');
		answers({ status: 'skipped', reason: 'already_done' });
		await askCard(question({ messages: [many[0], { role: 'assistant', content: 'x'.repeat(MAX_CHARACTERS + 5) }] }), never);
		expect(sent[1].messages.map((m) => m.content.length)).toEqual([MAX_CHARACTERS]);
	});
});

describe('what comes back', () => {
	it('asks no more once the server stopped, until the account changes', async () => {
		answers({ status: 'stopped', reason: 'account_limit' });
		expect(await askCard(question(), never)).toMatchObject({ status: 'stopped', reason: 'account_limit' });
		expect(await askCard(question(), never)).toMatchObject({ status: 'stopped', reason: 'account_limit' });
		expect(sent).toHaveLength(1);
		h.accountChanged.run();
		answers({ status: 'skipped', reason: 'already_done' });
		expect(await askCard(question(), never)).toMatchObject({ status: 'skipped' });
		expect(sent).toHaveLength(2);
	});

	it.each([
		['new answers', ANSWER, undefined],
		['older chats', undefined, ANSWER]
	])('goes on with the other kind when only the limit of %s is reached', async (_, full, other) => {
		answers({ status: 'stopped', reason: 'account_limit' });
		await askCard(question({ answerId: full }), never);
		answers({ status: 'ready', title: 'A letter' });
		expect(await askCard(question({ answerId: other }), never)).toMatchObject({ status: 'ready' });
		expect(await askCard(question({ answerId: full }), never)).toMatchObject({ status: 'stopped', reason: 'account_limit' });
		expect(sent).toHaveLength(2);
	});

	it('goes on with new answers when older chats are off for the account', async () => {
		first = { status: 'stopped', reason: 'older_chats_off' };
		const older = question({ answerId: undefined });
		expect(await askCard(older, never)).toMatchObject({ status: 'stopped', reason: 'older_chats_off' });
		expect(await askCard(older, never)).toMatchObject({ status: 'stopped', reason: 'older_chats_off' });
		expect(sent).toHaveLength(0);
		first = { status: 'skipped', reason: 'no_text' };
		expect(await askCard(question(), never)).toMatchObject({ status: 'ready' });
		expect(sent).toHaveLength(1);
	});

	it('asks for every older chat without its text first, and sends none that is paid already', async () => {
		vi.useFakeTimers();
		const older = question({ answerId: undefined });
		const asked = async (): Promise<unknown> => {
			const reply = askCard(older, never);
			await vi.advanceTimersByTimeAsync(OLDER_CHAT_PAUSE_MS);
			return reply;
		};
		expect(await asked()).toMatchObject({ status: 'ready' });
		expect(sent).toHaveLength(1);
		first = { status: 'skipped', reason: 'already_done' };
		expect(await asked()).toMatchObject({ status: 'skipped', reason: 'already_done' });
		expect(sent, 'no text of the paid one').toHaveLength(1);
		expect(h.redact).toHaveBeenCalledTimes(2);
		first = { status: 'skipped', reason: 'no_text' };
		expect(await asked(), 'the next one may still be paid').toMatchObject({ status: 'ready' });
	});

	it('sends no text of an older chat to a server that makes only new answers for the account', async () => {
		await askCard(question(), never);
		expect(sent).toHaveLength(1);
		first = { status: 'stopped', reason: 'older_chats_off' };
		expect(await askCard(question({ answerId: undefined }), never)).toMatchObject({ status: 'stopped', reason: 'older_chats_off' });
		expect(sent).toHaveLength(1);
		expect(await askCard(question(), never)).toMatchObject({ status: 'ready' });
	});

	it('stops both kinds when the total of the day is reached', async () => {
		answers({ status: 'stopped', reason: 'day_limit' });
		await askCard(question(), never);
		expect(await askCard(question({ answerId: undefined }), never)).toMatchObject({ status: 'stopped', reason: 'day_limit' });
		expect(sent).toHaveLength(1);
	});

	it('asks a server without cards once and then never again', async () => {
		vi.useFakeTimers();
		first = null;
		const asked = askCard(question(), never);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(await asked).toMatchObject({ status: 'stopped', reason: 'not_there' });
		expect(await askCard(question(), never)).toMatchObject({ status: 'stopped', reason: 'not_there' });
		expect(h.send).toHaveBeenCalledTimes(1);
	});

	it('says that a result was lost when the connection breaks', async () => {
		answer = null;
		const asked = askCard(question(), never);
		await vi.waitFor(() => expect(sent).toHaveLength(1));
		h.closed.forEach((end) => end());
		expect(await asked).toMatchObject({ status: 'failed', retry: true, lost: true });
	});

	it('is not lost when it never left the device', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		h.connection.now = null;
		expect(await askCard(question(), never)).toEqual({ status: 'failed', reason: 'unavailable', retry: true, left: null });
		h.connection.now = {};
		h.send.mockRejectedValue(new Error('another connection'));
		expect(await askCard(question(), never)).toEqual({ status: 'failed', reason: 'unavailable', retry: true, left: null });
	});

	it('leaves a pause between older chats and none before a new answer', async () => {
		vi.useFakeTimers();
		await askCard(question({ answerId: undefined }), never);
		await askCard(question(), never);
		expect(sent).toHaveLength(2);
		const second = askCard(question({ answerId: undefined }), never);
		await vi.advanceTimersByTimeAsync(OLDER_CHAT_PAUSE_MS - 100);
		expect(sent).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(200);
		expect(await second).toMatchObject({ status: 'ready' });
	});

	it('takes no answer that belongs to another chat', async () => {
		answers({ status: 'ready', title: 'Other', chat_id: ANSWER });
		expect(await askCard(question(), never)).toMatchObject({ status: 'failed', reason: 'unreadable' });
	});

	it('gives nothing back once it was cancelled or the account changed', async () => {
		for (const end of [(c: AbortController): void => c.abort(), (): void => h.accountChanged.run()]) {
			const cancel = new AbortController();
			answer = null;
			const before = sent.length;
			const asked = askCard(question(), cancel.signal);
			await vi.waitFor(() => expect(sent.length).toBeGreaterThan(before));
			end(cancel);
			arrive(sent.at(-1)!, { status: 'ready', title: 'Late' });
			expect(await asked).toBeUndefined();
		}
	});

	it('runs one request at a time', async () => {
		answer = null;
		const one = askCard(question(), never);
		const two = askCard(question({ answerId: undefined }), never);
		await vi.waitFor(() => expect(sent).toHaveLength(1));
		answers({ status: 'ready', title: 'A letter' });
		expect(sent).toHaveLength(1);
		arrive(sent[0], { status: 'skipped', reason: 'already_done' });
		await one;
		expect(await two).toMatchObject({ status: 'ready' });
		expect(sent[1]).not.toHaveProperty('answer_id');
	});
});

describe('whether pictures are made for the account', () => {
	const { chatId, language } = question();
	const about = { chatId, answerId: ANSWER, language };
	it('is asked once and without text, and the next request needs no first question', async () => {
		expect(await Promise.all([cardsAreMade(about), cardsAreMade(about)])).toEqual([true, true]);
		expect(h.send).toHaveBeenCalledTimes(1);
		expect(sent).toHaveLength(0);
		expect(await askCard(question(), never)).toMatchObject({ status: 'ready' });
		expect(h.send).toHaveBeenCalledTimes(2);
	});
	it('is no when the server makes none, and nothing more is asked', async () => {
		first = { status: 'stopped', reason: 'switched_off' };
		expect(await cardsAreMade(about)).toBe(false);
		expect(await askCard(question(), never)).toMatchObject({ status: 'stopped' });
		expect(h.send).toHaveBeenCalledTimes(1);
	});
	it('is asked again when nobody could be asked, and for another account', async () => {
		h.connection.now = null;
		expect(await cardsAreMade(about)).toBe(false);
		h.connection.now = {};
		expect(await cardsAreMade(about)).toBe(true);
		h.accountChanged.run();
		expect(await cardsAreMade(about)).toBe(true);
		expect(h.send).toHaveBeenCalledTimes(2);
	});
});
