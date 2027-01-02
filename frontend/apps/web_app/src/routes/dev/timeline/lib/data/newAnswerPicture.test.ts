// contract-test-file: tooling
/** What is sent and kept for an answer that has just been written; the server is played, the answers are made up. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CardQuestion, CardReply } from './askCard';
import type { LatestMessage } from './chatContent';
import type { KeptPicture } from './pictureStore';

const h = vi.hoisted(() => ({
	on: true,
	chat: null as Record<string, unknown> | null,
	last: null as Record<string, unknown> | null,
	note: false,
	asked: [] as unknown[],
	replies: [] as (() => unknown)[],
	/** The chat is answered by an agent on the person's own computer, which wrote this picture. */
	agent: undefined as { picture: unknown } | undefined,
	kept: [] as { chatId: string; version: number; picture: unknown }[]
}));

vi.mock('svelte-i18n', async () => ({ locale: (await import('svelte/store')).readable('de-DE') }));
vi.mock('@openmates/ui/src/services/db', () => ({
	chatDB: { getChat: async () => h.chat, getMessageWindowForChat: async () => ({
			messages: [...(h.last ? [{ role: 'assistant', created_at: 1, ...h.last }] : []), ...(h.note ? [{ role: 'system', created_at: 2, message_id: 'note', content: 'Call ended' }] : [])]
		}) }
}));
vi.mock('@openmates/ui/src/services/localAgentChat', () => ({
	localAgentOf: async () => h.agent ?? null,
	pictureOfLocalAgent: async () => h.agent?.picture ?? null
}));
vi.mock('./answerText', () => ({ answerText: async (_chatId: string, { content }: { content: string }) => content.replace(/\[result\]/, '') }));
vi.mock('./askCard', () => ({
	cardsSwitchedOn: () => h.on,
	askCard: async (question: CardQuestion) => {
		h.asked.push(question);
		return h.replies.shift()?.();
	}
}));
vi.mock('./hiddenNames', async () => ({
	withNames: (content: Record<string, unknown>, names: (text: string) => string) =>
		Object.fromEntries(Object.entries(content).map(([key, value]) => [key, typeof value === 'string' ? names(value) : value]))
}));
vi.mock('./pictureStore', () => ({
	mayKeep: (chat: Record<string, unknown> | null) => !!chat && !chat.is_hidden && !chat.team_id && !chat.is_incognito,
	keptPicture: async () => (h.kept.length ? { picture: h.kept.at(-1)?.picture, current: false } : undefined),
	keepPicture: async (chatId: string, version: number, picture: KeptPicture) => void h.kept.push({ chatId, version, picture })
}));

const PICTURE = { template: 'yesno', lang: 'en', answer: 'Yes', reason: 'Basil likes the sun' };
const ready = (picture: Record<string, unknown> | null = PICTURE): CardReply => ({ status: 'ready', title: 'Basil', picture, left: 5 });
const same = (text: string): string => text;
const now = (): number => Date.now() / 1000;
const chat = (at = now()): LatestMessage[] => [
	{ role: 'user', content: 'Does basil like the sun?', streaming: false, id: 'question', at },
	{ role: 'assistant', content: 'Yes, it does.[result]', streaming: false, id: h.agent ? 'local-agent-run-answer' : 'answer', at }
];

/** The answer is the one of an agent on the person's own computer. */
function byAgent(agent: NonNullable<typeof h.agent>): void {
	h.agent = agent;
	h.last = { message_id: 'local-agent-run-answer', content: 'Yes, it does.[result]' };
}

/** A page that was just opened. */
async function fetchIt(messages = chat(), names = same): Promise<boolean> {
	vi.resetModules();
	return (await (await import('./newAnswerPicture')).answerPictureComing('chat', messages, names, 'tint')) ?? false;
}

/** What this device remembers across a reload. */
const sent = new Map<string, string>();
vi.stubGlobal('localStorage', {
	getItem: (key: string) => sent.get(key) ?? null,
	setItem: (key: string, value: string) => void sent.set(key, value),
	removeItem: (key: string) => void sent.delete(key)
});

// The pauses between requests are not waited for.
vi.stubGlobal('setTimeout', (run: () => void) => queueMicrotask(run));

beforeEach(() => {
	h.on = true;
	h.note = false;
	h.chat = { chat_id: 'chat', messages_v: 2 };
	h.last = { message_id: 'answer', content: 'Yes, it does.[result]' };
	h.asked = [];
	h.replies = [];
	h.agent = undefined;
	h.kept = [];
	sent.clear();
});

describe('the picture of a new answer', () => {
	it('is asked for once and kept with the answer it belongs to', async () => {
		h.replies = [ready];
		expect(await fetchIt()).toBe(true);
		expect(h.asked).toEqual([
			{
				chatId: 'chat',
				answerId: 'answer',
				language: 'de',
				messages: [
					{ role: 'user', content: 'Does basil like the sun?' },
					{ role: 'assistant', content: 'Yes, it does.' }
				]
			}
		]);
		expect(h.kept).toEqual([{ chatId: 'chat', version: 2, picture: { drawn: { layout: 'results', info: PICTURE }, answer: 'answer', answerAt: expect.any(Number), tint: 'tint' } }]);
		const { answerPictureComing } = await import('./newAnswerPicture');
		expect(answerPictureComing('chat', chat(), same, 'tint'), 'it is over').toBeUndefined();
		expect(h.asked).toHaveLength(1);
	});

	it('is the one an agent on the own computer wrote, without asking the service', async () => {
		byAgent({ picture: PICTURE });
		expect(await fetchIt()).toBe(true);
		expect(h.asked).toEqual([]);
		expect(h.kept).toHaveLength(1);
		expect(sent.get('openmates.localAgents.pictures.own')).toBe('1');
	});

	it('of an agent needs no switched on picture service, which is then not asked either', async () => {
		h.on = false;
		byAgent({ picture: PICTURE });
		expect(await fetchIt()).toBe(true);
		byAgent({ picture: null });
		h.kept = [];
		expect(await fetchIt()).toBe(false);
		expect(h.asked).toEqual([]);
	});

	it.each([
		['wrote none', null],
		['wrote one that is not as described', { template: 'yesno', lang: 'en' }]
	])('is asked for and counted when the agent %s', async (_, picture) => {
		byAgent({ picture });
		h.replies = [ready];
		expect(await fetchIt()).toBe(true);
		expect(h.asked).toHaveLength(1);
		expect(sent.get('openmates.localAgents.pictures.own')).toBeUndefined();
		expect(sent.get('openmates.localAgents.pictures.service')).toBe('1');
	});

	it.each([
		['while switched off', () => (h.on = false)],
		['for a hidden chat', () => (h.chat = { ...h.chat, is_hidden: true })],
		['for a chat shared by link', () => (h.chat = { ...h.chat, is_shared: true })]
	])('sends nothing %s', async (_, set) => {
		set();
		expect(await fetchIt()).toBe(false);
		expect(h.asked).toEqual([]);
	});

	it('sends nothing for an answer from before the page was opened, or one still being written', async () => {
		expect(await fetchIt(chat(now() - 3600))).toBe(false);
		const [question, answer] = chat();
		expect(await fetchIt([question, { ...answer, streaming: true }])).toBe(false);
		expect(h.asked).toEqual([]);
	});

	it.each([
		['deleted', () => (h.last = { message_id: 'question', content: 'Does basil like the sun?' })],
		['changed', () => (h.last = { message_id: 'answer', content: 'No.' })],
		['hidden with its chat', () => (h.chat = { ...h.chat, is_hidden: true })],
		['removed with its chat', () => (h.chat = null)]
	])('is not kept when the answer was %s meanwhile', async (_, change) => {
		h.replies = [() => (change(), ready())];
		expect(await fetchIt()).toBe(false);
		expect(h.kept).toEqual([]);
	});

	it('is not kept when it is not as described, or after signing out', async () => {
		h.replies = [() => ready({ ...PICTURE, more: 'text' })];
		expect(await fetchIt()).toBe(false);
		h.replies = [() => undefined];
		expect(await fetchIt()).toBe(false);
		expect(h.kept).toEqual([]);
	});

	it('asks a second time when the result never arrived, and says so', async () => {
		h.replies = [() => ({ status: 'failed', reason: 'unavailable', retry: true, lost: true, left: null }), ready];
		expect(await fetchIt()).toBe(true);
		expect(h.asked).toMatchObject([{ answerId: 'answer' }, { answerId: 'answer', retry: true }]);
	});

	const skipped = (reason: string) => (): CardReply => ({ status: 'skipped', reason, left: 5 });

	it('is not paid for again by a second device, also after a reload there', async () => {
		h.replies = [skipped('already_done'), ready];
		expect(await fetchIt()).toBe(false);
		expect(h.asked).toHaveLength(1);
		h.replies = [skipped('running'), skipped('running'), skipped('already_done'), ready];
		expect(await fetchIt()).toBe(false);
		expect(h.asked.slice(1)).toMatchObject([{}, { retry: false }, { retry: false }]);
		h.replies = [skipped('already_done'), ready];
		expect(await fetchIt()).toBe(false);
		h.replies = [skipped('not_allowed'), ready];
		expect(await fetchIt()).toBe(false);
	});

	/** A page that asks and is left before the reply is here. */
	async function leftMeanwhile(): Promise<void> {
		h.replies = [() => undefined];
		expect(await fetchIt()).toBe(false);
		h.asked = [];
	}

	it('is asked for once more after a reload in the middle', async () => {
		await leftMeanwhile();
		h.replies = [skipped('running'), skipped('already_done'), ready];
		expect(await fetchIt()).toBe(true);
		expect(h.asked).toMatchObject([{}, { retry: false }, { retry: true }]);
	});

	it('is not paid for again by a second tab that waited while the first one got it', async () => {
		const kept = { chatId: 'chat', version: 2, picture: { answer: 'answer' } };
		sent.set('timeline_sent_answers', 'answer');
		h.replies = [skipped('running'), () => (h.kept.push(kept), skipped('already_done')()), ready];
		expect(await fetchIt()).toBe(true);
		expect(h.asked.some((question) => (question as CardQuestion).retry)).toBe(false);
	});

	it('is asked for anew only once, however often the page is reloaded', async () => {
		await leftMeanwhile();
		h.replies = [skipped('already_done'), () => undefined];
		expect(await fetchIt()).toBe(false);
		expect(h.asked).toMatchObject([{}, { retry: true }]);
		h.asked = [];
		h.replies = [skipped('already_done'), ready];
		expect(await fetchIt()).toBe(false);
		h.replies = [() => ({ status: 'failed', reason: 'model', retry: true, left: 5 }), ready];
		expect(await fetchIt()).toBe(false);
		expect(h.asked.some((question) => (question as CardQuestion).retry)).toBe(false);
	});

	it('is the picture of a call, whose note stands behind the answer', async () => {
		h.replies = [ready];
		h.note = true;
		expect(await fetchIt()).toBe(true);
	});

	it('shows the hidden names again, and no picture with a stand-in that has no name', async () => {
		const hidden = (): CardReply => ready({ ...PICTURE, reason: '[NAME_1_ab] likes it' });
		h.replies = [hidden];
		expect(await fetchIt(chat(), (text) => text.replace('[NAME_1_ab]', 'Robin'))).toBe(true);
		expect(h.kept).toMatchObject([{ picture: { drawn: { info: { reason: 'Robin likes it' } } } }]);
		h.replies = [hidden];
		expect(await fetchIt()).toBe(false);
	});
});
