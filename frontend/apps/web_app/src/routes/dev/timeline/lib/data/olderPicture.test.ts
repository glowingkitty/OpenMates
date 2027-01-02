// contract-test-file: tooling
/** When an answer from before the page was opened is sent for a picture, how often, and what stays. The server is played. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CardQuestion, CardReply } from './askCard';
import type { LatestMessage } from './chatContent';

const h = vi.hoisted(() => ({
	on: true,
	used: {} as Record<string, number>,
	made: [] as (boolean | null)[],
	looked: 0,
	ordinary: true,
	unshared: true,
	there: true,
	choice: null as unknown,
	keeps: true,
	asked: [] as unknown[],
	replies: [] as unknown[],
	change: () => undefined as void,
	connected: true,
	opened: () => undefined as void
}));

vi.mock('svelte-i18n', async () => ({ locale: (await import('svelte/store')).readable('de-DE') }));
vi.mock('@openmates/ui/src/services/db', () => ({ chatDB: { getChat: async (id: string) => ({ chat_id: id, last_edited_overall_timestamp: h.used[id] ?? 100 }) } }));
vi.mock('@openmates/ui/src/services/websocketService', () => ({
	webSocketService: { getConnectionForSend: () => (h.connected ? {} : null), addEventListener: (_: string, run: () => void) => void (h.opened = run) }
}));
vi.mock('./accountScope', () => ({ onAccountChange: (run: () => void) => void (h.change = run) }));
vi.mock('./answerText', () => ({ answerText: async () => 'Two cups. | Rice | Water |' }));
vi.mock('./askCard', () => ({
	cardsSwitchedOn: () => h.on,
	olderCardsAreMade: async () => (h.looked++, h.made.shift() ?? null),
	askCard: async (question: CardQuestion) => (h.asked.push(question), h.replies.shift())
}));
vi.mock('./newAnswerPicture', () => ({
	lastAnswer: (messages: LatestMessage[]) => (messages.at(-1)?.role === 'assistant' ? messages.at(-1) : undefined),
	stillThere: async () => h.there,
	keepReply: async (_chat: string, _answer: unknown, reply: CardReply) => h.keeps && reply.status === 'ready' && !!reply.picture
}));
vi.mock('./olderChoice', () => ({ isOrdinary: async () => h.ordinary, surelyNotShared: async () => h.unshared, textsOf: async () => h.choice }));

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
	getItem: (key: string) => store.get(key) ?? null,
	setItem: (key: string, value: string) => void store.set(key, value),
	removeItem: (key: string) => void store.delete(key)
});

const ready: CardReply = { status: 'ready', title: 'Rice', picture: { template: 'number' }, left: 5 };
const said: LatestMessage[] = [
	{ role: 'user', content: 'How much water for rice?', streaming: false, id: 'q', at: 1 },
	{ role: 'assistant', content: 'Two cups.', streaming: false, id: 'a', at: 2 }
];

type Page = typeof import('./olderPicture');
/** A page that was just opened, on which the server said what it makes. */
async function open(...made: (boolean | null)[]): Promise<Page> {
	vi.resetModules();
	h.made = made.length ? made : [true];
	h.looked = 0;
	const page = await import('./olderPicture');
	page.olderWanted('rice');
	await new Promise((resolve) => setTimeout(resolve));
	return page;
}
const fetchIt = (page: Page, near = true, chat = 'rice'): Promise<boolean> | undefined => page.olderPictureComing(chat, said, () => near, (text) => text, 'tint');

beforeEach(() => {
	store.clear();
	Object.assign(h, { on: true, connected: true, used: {}, ordinary: true, unshared: true, there: true, keeps: true, asked: [], replies: [] });
	h.choice = { texts: [{ role: 'user', content: 'How much water for rice?' }, { role: 'assistant', content: 'Two cups.' }] };
});

describe('the picture of an older answer', () => {
	it('is asked for once, about the chat and not as a new answer, with the table of the answer', async () => {
		const page = await open();
		h.replies = [ready];
		expect(await fetchIt(page)).toBe(true);
		expect(h.asked).toEqual([
			{ chatId: 'rice', language: 'de', messages: [{ role: 'user', content: 'How much water for rice?' }, { role: 'assistant', content: 'Two cups. | Rice | Water |' }] }
		]);
		expect(fetchIt(page), 'once per page').toBeUndefined();
	});

	it('is never asked for while the server makes none for this account', async () => {
		const page = await open(false);
		expect(fetchIt(page)).toBeUndefined();
		expect(page.olderWanted('other')).toBe(false);
		expect(h.looked).toBe(1);
		expect(h.asked).toEqual([]);
	});

	it('is never asked for while cards are switched off', async () => {
		h.on = false;
		const page = await open(true, true);
		expect(fetchIt(page)).toBeUndefined();
		expect(h.looked).toBe(0);
	});

	it('asks again with another chat when the first says nothing about the account, but not for ever', async () => {
		const page = await open(null, null, null, true);
		for (let i = 0; i < 5; i++) {
			expect(page.olderWanted(`chat ${i}`)).toBe(false);
			await new Promise((resolve) => setTimeout(resolve));
		}
		expect(h.looked).toBe(3);
	});

	it('waits for the connection after a reload, however many cards are there before it', async () => {
		h.connected = false;
		const page = await open(true);
		const told = vi.fn();
		page.onOlderMade(told);
		for (let i = 0; i < 5; i++) expect(page.olderWanted(`chat ${i}`)).toBe(false);
		expect(h.looked).toBe(0);
		h.connected = true;
		h.opened();
		await new Promise((resolve) => setTimeout(resolve));
		expect(h.looked).toBe(1);
		expect(told, 'the cards are looked at again').toHaveBeenCalledOnce();
		h.replies = [ready];
		expect(await fetchIt(page)).toBe(true);
		h.opened();
		expect(h.looked, 'a later connection asks nothing again').toBe(1);
	});

	it('sends nothing for a card that was only scrolled past, and asks when it comes back', async () => {
		const page = await open();
		expect(await fetchIt(page, false)).toBe(false);
		expect(h.asked).toEqual([]);
		h.replies = [ready];
		expect(await fetchIt(page)).toBe(true);
	});

	it.each<[string, () => void]>([
		['is not an ordinary one', () => (h.ordinary = false)],
		['is shared, or may be', () => (h.unshared = false)],
		['went on meanwhile', () => (h.there = false)],
		['had a call in it', () => (h.choice = 'never')],
		['cannot be read yet', () => (h.choice = 'later')]
	])('sends nothing when the chat %s', async (_, set) => {
		const page = await open();
		set();
		expect(await fetchIt(page)).toBe(false);
		expect(h.asked).toEqual([]);
	});

	it('goes one chat after the other and ends with the first limit', async () => {
		const page = await open();
		h.replies = [{ status: 'stopped', reason: 'account_limit', left: 0 }, ready];
		const both = [fetchIt(page, true, 'rice'), fetchIt(page, true, 'pasta')];
		expect(await Promise.all(both)).toEqual([false, false]);
		expect(h.asked).toHaveLength(1);
	});

	it('is asked for once more after a page that was closed in the middle, never a third time', async () => {
		h.replies = [undefined];
		expect(await fetchIt(await open())).toBe(false);
		h.replies = [undefined];
		expect(await fetchIt(await open())).toBe(false);
		expect(h.asked).toMatchObject([{ chatId: 'rice' }, { chatId: 'rice' }]);
		expect(JSON.stringify(h.asked), 'it never asks to be paid for twice').not.toContain('retry');
		expect(fetchIt(await open(true, true))).toBeUndefined();
		expect(h.asked).toHaveLength(2);
	});

	it.each<[string, CardReply]>([
		['the server has none', { ...ready, picture: null }],
		['another device has it', { status: 'skipped', reason: 'already_done', left: 5 }]
	])('is not asked for at the next visit when %s', async (_, reply) => {
		h.replies = [reply];
		expect(await fetchIt(await open())).toBe(false);
		expect(fetchIt(await open(true, true))).toBeUndefined();
		expect(h.asked).toHaveLength(1);
	});

	it('is asked for as if for the first time when nothing had been sent', async () => {
		h.replies = [{ status: 'failed', reason: 'privacy_check', retry: true, left: null }];
		expect(await fetchIt(await open())).toBe(false);
		h.replies = [ready];
		expect(await fetchIt(await open())).toBe(true);
		expect(h.asked[1]).not.toHaveProperty('retry');
	});

	it('sends nothing older once the server refused a chat as not among the newest', async () => {
		h.used = { rice: 50, older: 40, newer: 60 };
		const page = await open();
		h.replies = [{ status: 'skipped', reason: 'not_newest', left: null }, ready];
		expect(await fetchIt(page)).toBe(false);
		expect(await fetchIt(page, true, 'older')).toBe(false);
		expect(await fetchIt(page, true, 'newer')).toBe(true);
		expect(h.asked).toMatchObject([{ chatId: 'rice' }, { chatId: 'newer' }]);
	});

	it('is dropped when another person signs in', async () => {
		const page = await open();
		h.replies = [ready];
		const coming = fetchIt(page);
		h.change();
		expect(await coming).toBe(false);
		expect(h.asked).toEqual([]);
	});
});
