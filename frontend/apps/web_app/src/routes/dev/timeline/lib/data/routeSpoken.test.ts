/**
 * Sentences said in a call: each goes to its own card once, nothing on the screen opens or closes,
 * and the next sentence is understood from the card talked about last. The rules that choose the
 * card are tested in the Rust core (orchestrator_route_tests.rs).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
	vi.stubGlobal('$state', <T>(value: T): T => value);
});

type Card = { id: string; title: string; source: string; state: string; time: number };
const h = vi.hoisted(() => ({
	route: vi.fn(),
	ask: vi.fn(),
	send: vi.fn(),
	toOpenCard: vi.fn(),
	records: vi.fn(async (): Promise<object> => ({})),
	question: vi.fn(async (moment: object) => ({ asked: moment })),
	cards: new Map<string, Card>()
}));

vi.mock('@openmates/ui/src/services/projectService', () => ({ listProjects: async () => [] }));
// The same path as in the code: it is looked up at build time, not imported by its package name.
vi.mock('../../../../../../../../packages/ui/src/services/orchestratorConversation.ts', () => ({
	orchestratorRoutingContext: h.records
}));
vi.mock('@openmates/ui/src/components/enter_message/handlers/sendHandlers', () => ({
	redactForRouting: async (words: string) => ({ markdown: words, mappings: [] })
}));
vi.mock('@openmates/ui/src/services/rustCore/crypto/orchestratorRouteOps', () => ({
	orchestratorRoute: h.route,
	orchestratorRouteQuestion: h.question,
	orchestratorNamesAnotherCard: async () => false
}));
vi.mock('../conversation/ready', () => ({
	stopIfChanged: (same: () => boolean) => {
		if (!same()) throw new Error('changed');
	}
}));
vi.mock('@openmates/ui/src/stores/incognitoModeStore', () => ({ incognitoMode: { get: () => false } }));
vi.mock('../card/api', () => ({ sendPartsToCard: h.toOpenCard }));
vi.mock('../input/composerSend', () => ({ sendParts: h.send }));
vi.mock('./cards.svelte', () => ({ timeline: { all: [] }, cardById: (id: string) => h.cards.get(id) }));
vi.mock('./consent.svelte', () => ({ readConsent: async () => ({ state: 'granted', orchestratorChatId: 'talk' }) }));
vi.mock('./routeQuestion', () => ({ askWhere: h.ask }));

import { nav } from '../core/nav.svelte';
import { routeSpoken, routing } from './routing.svelte';

let sender = 'ann';
let count = 0;
const say = (text: string, turnId = `turn-${++count}`) => {
	const then = sender;
	return routeSpoken(text, { turnId, conversationId: 'talk', sameSender: () => sender === then });
};
const send = (...parts: object[]) => ({ kind: 'send', parts });
const started = (text: string) => ({ text, target: 'new', card_id: null, project_id: null, change: 'started' });
const moves = (text: string, card_id: string) => ({ text, target: 'card', card_id, project_id: null, change: 'moves' });
const stays = (text: string, card_id: string) => ({ ...moves(text, card_id), change: 'stays' });
const sent = () => h.send.mock.calls.map(([chat, parts]) => [chat, parts]);
const lastMoment = () => h.question.mock.calls.at(-1)?.[0] as { open_card: { chat_id: string; title: string } | null; chat_open: boolean };
const card = (id: string, title: string): Card => ({ id, title, source: 'chat', state: 'done', time: 0 });

beforeEach(() => {
	vi.clearAllMocks();
	h.send.mockReset();
	h.cards = new Map([['moon', card('moon', 'The moon')], ['bakery', card('bakery', 'Bakery logo')]]);
	h.ask.mockResolvedValue({ state: 'answered', answers: {} });
	h.records.mockResolvedValue({});
	sender = 'ann';
	Object.assign(nav, { open: null, freshCardId: null, inCall: true });
	Object.assign(routing, { consent: true, last: null });
});

describe('a sentence said in a call', () => {
	// contract-test: supporting surface=gui.web assertions=conversation-routing.target.belongs
	it('starts a chat with its own card, and the next topic another one', async () => {
		h.route.mockResolvedValueOnce(send(started('Who was Einstein?'))).mockResolvedValueOnce(send(started('A recipe for soup')));
		const one = await say('Who was Einstein?');
		const two = await say('A recipe for soup');
		if (one.kind !== 'placed' || two.kind !== 'placed') throw new Error('not placed');
		expect(one.parts[0].cardId).not.toBe(two.parts[0].cardId);
		expect(sent()).toEqual([
			[one.parts[0].cardId, ['Who was Einstein?']],
			[two.parts[0].cardId, ['A recipe for soup']]
		]);
		expect(nav.freshCardId).toBe(two.parts[0].cardId);
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.target.belongs
	it('is understood from the card talked about last, also before that card has a title', async () => {
		nav.open = { kind: 'card', id: 'moon', mode: 'chat' };
		h.route.mockResolvedValueOnce(send(started('Who was Einstein?')));
		const one = await say('Who was Einstein?');
		if (one.kind !== 'placed') throw new Error('not placed');
		// An open chat does not hold a new topic back in a call.
		expect(lastMoment()).toMatchObject({ open_card: { chat_id: 'moon' }, chat_open: false });

		const id = one.parts[0].cardId as string;
		h.route.mockResolvedValue(send(stays('When was he born?', id)));
		await say('When was he born?');
		expect(lastMoment().open_card).toMatchObject({ chat_id: id, title: 'Who was Einstein?' });
		h.cards.set(id, card(id, 'Albert Einstein'));
		await say('And where?');
		expect(lastMoment().open_card).toMatchObject({ chat_id: id, title: 'Albert Einstein' });

		// The person opens another card during the call: that one counts now.
		nav.open = { kind: 'card', id: 'bakery', mode: 'chat' };
		await say('Make it bigger');
		expect(lastMoment().open_card?.chat_id).toBe('bakery');
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.target.belongs
	it('goes into an earlier chat and leaves the screen as it is', async () => {
		nav.open = { kind: 'card', id: 'moon', mode: 'chat' };
		h.records.mockResolvedValue({
			orchestrator_chat_records: [{ chat_id: 'bakery', title: 'Bakery logo', line: 'x', state: 'done', project_id: null }]
		});
		h.route.mockResolvedValueOnce(send(moves('Make the bakery logo blue', 'bakery')));
		expect(await say('Make the bakery logo blue')).toMatchObject({ kind: 'placed', parts: [{ cardId: 'bakery' }] });
		expect(h.records).toHaveBeenCalledWith('talk', 'Make the bakery logo blue');
		expect(sent()).toEqual([['bakery', ['Make the bakery logo blue']]]);
		expect(nav.open).toEqual({ kind: 'card', id: 'moon', mode: 'chat' });
		expect(nav.freshCardId).toBe('bakery');
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.call.once
	it('is never sent twice, also when it is repeated while the first try runs', async () => {
		h.route.mockResolvedValue(send(moves('How far is it?', 'moon')));
		const [one, two] = await Promise.all([say('How far is it?', 'same'), say('How far is it?', 'same')]);
		expect(two).toBe(one);
		expect(await say('How far is it?', 'same')).toBe(one);
		expect(h.send).toHaveBeenCalledTimes(1);
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.call.once
	it('sends only the missing half when it is repeated, also after another sentence', async () => {
		h.route
			.mockResolvedValueOnce(send(moves('How far is the moon', 'moon'), started('who was Einstein')))
			.mockResolvedValueOnce(send(moves('Make the logo blue', 'bakery')));
		h.send.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('offline'));
		const words = 'How far is the moon and who was Einstein';
		await expect(say(words, 'half')).rejects.toThrow('offline');
		await say('Make the logo blue');
		expect(await say(words, 'half')).toMatchObject({ kind: 'placed', parts: [{ cardId: 'moon' }, { target: 'new' }] });
		expect(sent().map(([, parts]) => parts)).toEqual([
			['How far is the moon'], ['who was Einstein'], ['Make the logo blue'], ['who was Einstein']
		]);
		expect(h.ask).toHaveBeenCalledTimes(2);
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.call.once
	it('waits for the one before it', async () => {
		let finish = (): void => {};
		h.send.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
		h.route.mockResolvedValueOnce(send(started('Who was Einstein?')));
		const one = say('Who was Einstein?');
		await vi.waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
		h.route.mockResolvedValueOnce(send(started('When was he born?')));
		const two = say('When was he born?');
		await Promise.resolve();
		expect(h.question).toHaveBeenCalledTimes(1);
		finish();
		await Promise.all([one, two]);
		expect(lastMoment().open_card?.title).toBe('Who was Einstein?');
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.target.no-guess-writes
	it('hands back the cards of a question, and then both sentences go to the named one', async () => {
		h.records.mockResolvedValue({
			orchestrator_chat_records: [{ chat_id: 'bakery', title: 'Bakery logo', line: '', state: 'done', project_id: null }]
		});
		nav.freshCardId = 'moon';
		h.route.mockResolvedValueOnce({ kind: 'ask', candidates: ['bakery', 'moon'] });
		expect(await say('Make it bigger')).toEqual({
			kind: 'ask',
			candidates: [{ cardId: 'bakery', title: 'Bakery logo' }, { cardId: 'moon', title: 'The moon' }]
		});
		expect(h.send).not.toHaveBeenCalled();
		h.route.mockResolvedValueOnce(send(moves('The bakery one', 'bakery')));
		await say('The bakery one');
		expect(sent()).toEqual([['bakery', ['Make it bigger\n\nThe bakery one']]]);
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.switch.calm,conversation-routing.privacy.question
	it('stays in the call without a yes, without an answer, and when the call answers it', async () => {
		routing.consent = false;
		expect(await say('Who was Einstein?')).toEqual({ kind: 'call' });
		expect(h.ask).not.toHaveBeenCalled();
		routing.consent = true;
		h.ask.mockResolvedValueOnce({ state: 'unavailable' });
		nav.open = { kind: 'card', id: 'moon', mode: 'chat' };
		expect(await say('Who was Einstein?')).toEqual({ kind: 'call' });
		h.route.mockResolvedValueOnce(send({ ...started('How are you?'), target: 'conversation' }));
		expect(await say('How are you?')).toEqual({ kind: 'call' });
		expect(h.send).not.toHaveBeenCalled();
		expect(h.toOpenCard).not.toHaveBeenCalled();
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.privacy.question
	it('is not sent after a change of account, and the next account starts without what was said', async () => {
		h.route.mockResolvedValueOnce(send(started('Who was Einstein?')));
		await say('Who was Einstein?');
		h.ask.mockImplementationOnce(async () => {
			sender = 'ben';
			return { state: 'answered', answers: {} };
		});
		await expect(say('When was he born?')).rejects.toThrow('changed');
		expect(h.send).toHaveBeenCalledTimes(1);
		h.route.mockResolvedValueOnce(send(started('Hello')));
		nav.freshCardId = null;
		await say('Hello');
		expect(lastMoment().open_card).toBeNull();
	});
});
