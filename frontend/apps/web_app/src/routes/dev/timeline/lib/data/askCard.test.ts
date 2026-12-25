// contract-test-file: tooling
/** What leaves the device for a card: never a private detail, nothing while switched off, one at a time. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	redact: vi.fn(),
	fresh: vi.fn(),
	filter: vi.fn(),
	production: vi.fn(() => false),
	accountChanged: { run: (): void => undefined }
}));
vi.mock('@openmates/ui/src/config/api', () => ({ getApiUrl: () => 'https://api.example.org' }));
vi.mock('@openmates/ui/src/components/enter_message/handlers/sendHandlers', () => ({ redactTextForRouting: h.redact }));
vi.mock('@openmates/ui/src/services/preparedPrivacyForSend', () => ({
	freshPersonalPrivacyForSend: h.fresh,
	filterWithFreshPersonalPrivacy: h.filter
}));
vi.mock('../shell/environment', () => ({ usesProductionApi: h.production }));
vi.mock('./accountScope', () => ({ onAccountChange: (forget: () => void) => void (h.accountChanged.run = forget) }));

import { askCard, MAX_CHARACTERS, MAX_MESSAGES, type CardQuestion } from './askCard';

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
const fetched = vi.fn();
const answers = (body: Record<string, unknown>, status = 200): void =>
	void fetched.mockResolvedValue(new Response(JSON.stringify({ chat_id: CHAT, left: 3, ...body }), { status }));
const sentBody = (call = 0): Record<string, unknown> & { messages: { content: string }[] } => JSON.parse(fetched.mock.calls[call][1].body);

beforeEach(() => {
	vi.clearAllMocks();
	h.accountChanged.run();
	vi.stubEnv('VITE_TIMELINE_CARDS', '1');
	vi.stubGlobal('fetch', fetched);
	h.production.mockReturnValue(false);
	h.redact.mockImplementation(async (text: string) => text.replaceAll('Ada Example', '[NAME_1]'));
	h.fresh.mockResolvedValue({ generation: '7' });
	h.filter.mockImplementation((text: string) => ({ content: text.replaceAll('Sample Street 5', '[ADDRESS_1]') }));
	answers({ status: 'ready', title: 'A letter', picture: { template: 'fact' } });
});

describe('what leaves the device', () => {
	it('is sent with every private detail replaced by both checks', async () => {
		expect(await askCard(question(), never)).toEqual({ status: 'ready', title: 'A letter', picture: { template: 'fact' }, left: 3 });
		expect(sentBody()).toMatchObject({
			chat_id: CHAT,
			answer_id: ANSWER,
			retry: false,
			privacy_generation: '7',
			messages: [
				{ role: 'user', content: 'Write to [NAME_1], [ADDRESS_1]' },
				{ role: 'assistant', content: '[NAME_1] gets the letter.' }
			]
		});
		expect(JSON.stringify(fetched.mock.calls)).not.toMatch(/Ada|Sample Street/);
	});

	it.each([
		['the settings are still loading', () => h.redact.mockResolvedValue(null)],
		['the check fails', () => h.redact.mockRejectedValue(new Error('Ada Example'))],
		['the server names no version of the settings', () => h.fresh.mockResolvedValue({ generation: null })],
		['the settings changed during the check', () => h.filter.mockImplementation(() => { throw new Error('changed'); })]
	])('is nothing when %s', async (_, arrange) => {
		const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		arrange();
		expect(await askCard(question(), never)).toMatchObject({ status: 'failed', reason: 'privacy_check' });
		expect(fetched).not.toHaveBeenCalled();
		expect(JSON.stringify(warned.mock.calls)).not.toContain('Ada');
	});

	it('is nothing while switched off or against production', async () => {
		vi.stubEnv('VITE_TIMELINE_CARDS', '');
		expect(await askCard(question(), never)).toMatchObject({ status: 'stopped', reason: 'switched_off' });
		vi.stubEnv('VITE_TIMELINE_CARDS', '1');
		h.production.mockReturnValue(true);
		expect(await askCard(question(), never)).toMatchObject({ status: 'stopped', reason: 'switched_off' });
		expect(h.redact).not.toHaveBeenCalled();
		expect(fetched).not.toHaveBeenCalled();
	});

	it('stays within the limits of the server and keeps the newest', async () => {
		const many = Array.from({ length: 20 }, (_, i) => ({ role: 'user' as const, content: `message ${i}` }));
		await askCard(question({ messages: many }), never);
		expect(sentBody().messages).toHaveLength(MAX_MESSAGES);
		expect(sentBody().messages.at(-1)?.content).toBe('message 19');
		answers({ status: 'skipped', reason: 'already_done' });
		await askCard(question({ messages: [many[0], { role: 'assistant', content: 'x'.repeat(MAX_CHARACTERS + 5) }] }), never);
		expect(sentBody(1).messages.map((m) => m.content.length)).toEqual([MAX_CHARACTERS]);
	});
});

describe('what comes back', () => {
	it('asks no more once the server stopped, until the account changes', async () => {
		answers({ status: 'stopped', reason: 'account_limit' });
		expect(await askCard(question(), never)).toMatchObject({ status: 'stopped', reason: 'account_limit' });
		expect(await askCard(question(), never)).toMatchObject({ status: 'stopped', reason: 'account_limit' });
		expect(fetched).toHaveBeenCalledTimes(1);
		h.accountChanged.run();
		answers({ status: 'skipped', reason: 'already_done' });
		expect(await askCard(question(), never)).toMatchObject({ status: 'skipped' });
		expect(fetched).toHaveBeenCalledTimes(2);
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
		expect(fetched).toHaveBeenCalledTimes(2);
	});

	it('stops both kinds when the total of the day is reached', async () => {
		answers({ status: 'stopped', reason: 'day_limit' });
		await askCard(question(), never);
		expect(await askCard(question({ answerId: undefined }), never)).toMatchObject({ status: 'stopped', reason: 'day_limit' });
		expect(fetched).toHaveBeenCalledTimes(1);
	});

	it.each([
		[404, 'stopped'],
		[401, 'stopped'],
		[429, 'failed'],
		[500, 'failed']
	])('reads the refusal %i as %s', async (status, expected) => {
		answers({}, status);
		expect((await askCard(question(), never))?.status).toBe(expected);
	});

	it('says that a result was lost when the connection breaks', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		fetched.mockRejectedValue(new TypeError('network'));
		expect(await askCard(question(), never)).toMatchObject({ status: 'failed', retry: true, lost: true });
	});

	it('takes no answer that belongs to another chat', async () => {
		answers({ status: 'ready', title: 'Other', chat_id: ANSWER });
		expect(await askCard(question(), never)).toMatchObject({ status: 'failed', reason: 'unreadable' });
	});

	it('gives nothing back once it was cancelled or the account changed', async () => {
		for (const end of [(c: AbortController): void => c.abort(), (): void => h.accountChanged.run()]) {
			const cancel = new AbortController();
			let respond = (_: Response): void => undefined;
			fetched.mockReturnValueOnce(new Promise<Response>((resolve) => (respond = resolve)));
			const asked = askCard(question(), cancel.signal);
			const before = fetched.mock.calls.length;
			await vi.waitFor(() => expect(fetched.mock.calls.length).toBeGreaterThan(before));
			end(cancel);
			respond(new Response(JSON.stringify({ chat_id: CHAT, status: 'ready', title: 'Late' })));
			expect(await asked).toBeUndefined();
		}
	});

	it('runs one request at a time', async () => {
		let first = (_: Response): void => undefined;
		fetched.mockReturnValueOnce(new Promise<Response>((resolve) => (first = resolve)));
		const one = askCard(question(), never);
		const two = askCard(question({ answerId: undefined }), never);
		await vi.waitFor(() => expect(fetched).toHaveBeenCalledTimes(1));
		first(new Response(JSON.stringify({ chat_id: CHAT, status: 'skipped', reason: 'already_done' })));
		await one;
		expect(await two).toMatchObject({ status: 'ready' });
		expect(sentBody(1)).not.toHaveProperty('answer_id');
	});
});
