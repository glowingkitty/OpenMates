/**
 * Carrying a route out: nothing happens without the consent or an answer, a sentence is
 * never sent twice, and a card only comes to Now when the sentence really went there. The rules
 * that choose the card are tested in the Rust core (orchestrator_moment_tests.rs).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// This runner does not compile runes; the values themselves are what is tested here. Hoisted,
// because the imports below already use them.
vi.hoisted(() => {
	vi.stubGlobal('$state', <T>(value: T): T => value);
});

const h = vi.hoisted(() => ({
	route: vi.fn(),
	ask: vi.fn(),
	sendParts: vi.fn(),
	sendPartsToCard: vi.fn(),
	consent: vi.fn(),
	projects: vi.fn(async (): Promise<{ project_id: string; name: string }[]> => []),
	safe: vi.fn(async (words: string): Promise<string | null> => words),
	incognito: false,
	mappings: [] as { placeholder: string; original: string; type: string }[],
	question: vi.fn(async (moment: { safe_message: string }) => ({ sentence: moment.safe_message }))
}));

vi.mock('@openmates/ui/src/services/projectService', () => ({ listProjects: h.projects }));
vi.mock('@openmates/ui/src/components/enter_message/handlers/sendHandlers', () => ({
	redactForRouting: async (words: string) => {
		const markdown = await h.safe(words);
		return markdown === null ? null : { markdown, mappings: h.mappings };
	}
}));
vi.mock('@openmates/ui/src/services/rustCore/crypto/orchestratorRouteOps', () => ({
	orchestratorRoute: h.route,
	orchestratorRouteQuestion: h.question,
	orchestratorNamesAnotherCard: async () => true
}));
vi.mock('../conversation/ready', () => ({
	stopIfChanged: (same: () => boolean) => {
		if (!same()) throw new Error('changed');
	}
}));
// The same path as in the code: it is looked up at build time, not imported by its package name.
vi.mock('../../../../../../../../packages/ui/src/services/orchestratorConversation.ts', () => ({
	orchestratorRoutingContext: async () => ({ orchestrator_chat_records: [] })
}));
vi.mock('@openmates/ui/src/stores/incognitoModeStore', () => ({ incognitoMode: { get: () => h.incognito } }));
vi.mock('../card/api', () => ({ sendPartsToCard: h.sendPartsToCard }));
vi.mock('../input/composerSend', () => ({ sendParts: h.sendParts }));
vi.mock('./cards.svelte', () => ({
	timeline: { all: [] },
	cardById: (id: string) => ({ id, title: id, source: 'chat', state: 'done', time: 0, ...(id === 'secret' ? { incognito: true } : {}) })
}));
vi.mock('./consent.svelte', () => ({ readConsent: h.consent }));
vi.mock('./nowCard.svelte.ts', () => ({ nowCard: () => null, pickedProject: () => null }));
vi.mock('./routeQuestion', () => ({ askWhere: h.ask }));

import { nav } from '../core/nav.svelte';
import { namesAnotherCard, onRouted, routeSaid as routeSaidBy, routing, safeMoment } from './routing.svelte';

/** Who is signed in; words belong to the account and team that was active when they were sent off. */
let sender = 'ann';
const rememberSender = () => {
	const then = sender;
	return () => sender === then;
};
const routeSaid = (text: string, files: File[], chatId: string) => routeSaidBy(text, files, chatId, rememberSender());

const part = (text: string, over: object = {}) => ({
	text, target: 'card', card_id: 'einstein', project_id: null, change: 'moves', ...over
});
const answered = { state: 'answered', answers: {} };

beforeEach(() => {
	vi.clearAllMocks();
	sender = 'ann';
	h.incognito = false;
	h.sendParts.mockReset();
	h.ask.mockResolvedValue(answered);
	h.consent.mockResolvedValue({ state: 'granted', orchestratorChatId: 'talk', decidedAt: 1 });
	Object.assign(nav, { open: null, freshCardId: null, inCall: false });
	Object.assign(routing, { consent: true, last: null });
});

describe('routeSaid', () => {
	// contract-test: supporting surface=gui.web assertions=conversation-routing.switch.calm,conversation-routing.privacy.question
	it.each([null, false])('asks and moves nothing without a clear yes (%s)', async (consent) => {
		routing.consent = consent;
		expect(await routeSaid('When was he born?', [], 'talk')).toBe(false);
		expect(await namesAnotherCard('Back to Einstein', 'moon')).toBe(false);
		expect(h.safe).not.toHaveBeenCalled();
		expect(h.question).not.toHaveBeenCalled();
		expect(h.ask).not.toHaveBeenCalled();
		expect(h.sendParts).not.toHaveBeenCalled();
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.privacy.question
	it.each([
		null,
		{ state: 'declined', orchestratorChatId: 'talk', decidedAt: 2 },
		{ state: 'granted', orchestratorChatId: 'another talk', decidedAt: 2 }
	])('asks nothing when the server no longer has a yes for this conversation (%o)', async (stored) => {
		h.consent.mockResolvedValue(stored);
		expect(await routeSaid('Back to Einstein', [], 'talk')).toBe(false);
		expect(h.question).not.toHaveBeenCalled();
		expect(h.ask).not.toHaveBeenCalled();
	});

	// contract-test: supporting surface=gui.web assertions=incognito-chats.storage.tab-only
	it('words in an open Incognito chat stay there, and nothing is asked about them', async () => {
		nav.open = { kind: 'card', id: 'secret' } as typeof nav.open;
		expect(await routeSaid('Back to Einstein', [], 'talk')).toBe(true);
		expect(h.sendPartsToCard).toHaveBeenCalledExactlyOnceWith('secret', ['Back to Einstein'], expect.any(Function));
		for (const leaves of [h.safe, h.question, h.ask, h.route, h.sendParts]) expect(leaves).not.toHaveBeenCalled();
	});

	// contract-test: supporting surface=gui.web assertions=incognito-chats.mode.promise-kept
	it('with Incognito on no question is asked about new words, and no saved card gets them', async () => {
		h.incognito = true;
		expect(await routeSaid('Back to Einstein', [], 'talk')).toBe(false);
		for (const leaves of [h.safe, h.question, h.ask, h.route, h.sendParts, h.sendPartsToCard]) expect(leaves).not.toHaveBeenCalled();
	});

	// contract-test: supporting surface=gui.web assertions=incognito-chats.storage.tab-only
	it('an Incognito chat that only stands in Now is no part of a question', async () => {
		h.route.mockResolvedValue({ kind: 'parts', parts: [part('Back to Einstein', { target: 'conversation', card_id: null })] });
		for (const id of ['moon', 'secret']) {
			nav.freshCardId = id;
			await routeSaid('Back to Einstein', [], 'talk');
		}
		const asked = h.question.mock.calls.map(([moment]) => (moment as unknown as { open_card: { title: string } | null }).open_card);
		expect(asked).toMatchObject([{ title: 'moon' }, null]);
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.privacy.question
	it('a withdrawn consent counts at once, also for a sentence on its way', async () => {
		h.safe.mockImplementationOnce(async (words) => {
			routing.consent = false;
			return words;
		});
		expect(await routeSaid('Back to Einstein', [], 'talk')).toBe(false);
		expect(h.ask).not.toHaveBeenCalled();

		routing.consent = true;
		h.ask.mockImplementationOnce(async () => {
			routing.consent = false;
			return answered;
		});
		expect(await routeSaid('Back to Einstein', [], 'talk')).toBe(false);
		expect(h.route).not.toHaveBeenCalled();
		expect(h.sendParts).not.toHaveBeenCalled();
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.switch.calm,conversation-routing.target.open-card
	it('leaves the sentence where it was going when nobody answers', async () => {
		h.ask.mockResolvedValue({ state: 'unavailable' });
		expect(await routeSaid('When was he born?', [], 'talk')).toBe(false);
		nav.open = { kind: 'card', id: 'moon', mode: 'chat' };
		expect(await routeSaid('Back to Einstein', [], 'talk')).toBe(true);
		expect(h.sendPartsToCard).toHaveBeenCalledWith('moon', ['Back to Einstein'], expect.any(Function));
		expect(nav.open).not.toBeNull();
		expect(h.route).not.toHaveBeenCalled();
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.privacy.question
	it('asks with replaced personal data only, and not before the settings are loaded', async () => {
		h.safe.mockResolvedValueOnce('Write to [NAME_1]');
		h.route.mockResolvedValue({ kind: 'send', parts: [part('Write to Ann')] });
		await routeSaid('Write to Ann', [], 'talk');
		expect(h.ask).toHaveBeenCalledWith('talk', { sentence: 'Write to [NAME_1]' });
		h.safe.mockResolvedValueOnce(null);
		expect(await routeSaid('Write to Ann', [], 'talk')).toBe(false);
		expect(h.ask).toHaveBeenCalledTimes(1);
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.target.belongs
	it('sends to the chosen card with the chosen model, closes the open one and tells once', async () => {
		h.route.mockResolvedValue({ kind: 'send', parts: [part('Back to Einstein')] });
		nav.open = { kind: 'card', id: 'moon', mode: 'chat' };
		const phases: string[] = [];
		const stop = onRouted((routed) => phases.push(routed.phase));
		expect(await routeSaid('@best-model:fast Back to Einstein', [], 'talk')).toBe(true);
		stop();
		expect(h.sendParts.mock.calls[0].slice(0, 2)).toEqual(['einstein', ['@best-model:fast Back to Einstein']]);
		expect([nav.open, nav.freshCardId]).toEqual([null, 'einstein']);
		expect(phases).toEqual(['deciding', 'routed']);
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.target.two-requests
	it('sends only the missing half again after a failure', async () => {
		h.route.mockResolvedValue({
			kind: 'send',
			parts: [part('Back to Einstein'), part('how large is the moon', { target: 'new', card_id: null, change: 'started' })]
		});
		h.sendParts.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('offline'));
		const said = 'Back to Einstein and how large is the moon';
		await expect(routeSaid(said, [], 'talk')).rejects.toThrow('offline');
		expect(nav.freshCardId).toBeNull();
		expect(await routeSaid(said, [], 'talk')).toBe(true);
		expect(h.sendParts.mock.calls.map((call) => call[1])).toEqual([
			['Back to Einstein'], ['how large is the moon'], ['how large is the moon']
		]);
		expect(routing.last?.parts.map((p) => p.target)).toEqual(['card', 'new']);
		expect(h.ask).toHaveBeenCalledTimes(1);
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.target.no-guess-writes
	it('asks one question and then sends both sentences to the named card', async () => {
		h.route.mockResolvedValueOnce({ kind: 'ask', candidates: [] });
		expect(await routeSaid('Make the logo bigger', [], 'talk')).toBe(false);
		expect(routing.last?.phase).toBe('asking');
		h.route.mockResolvedValueOnce({ kind: 'send', parts: [part('The bakery one', { card_id: 'bakery' })] });
		await routeSaid('The bakery one', [], 'talk');
		expect(h.sendParts.mock.calls[0].slice(0, 2)).toEqual(['bakery', ['Make the logo bigger\n\nThe bakery one']]);
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.target.belongs
	it('a correction sends the sentence before it to the right card', async () => {
		h.route.mockResolvedValueOnce({ kind: 'send', parts: [part('Make the logo bigger')] });
		await routeSaid('Make the logo bigger', [], 'talk');
		h.route.mockResolvedValueOnce({
			kind: 'send', parts: [part('No, for the bakery', { card_id: 'bakery', change: 'corrected' })]
		});
		await routeSaid('No, for the bakery', [], 'talk');
		expect(h.sendParts.mock.calls[1].slice(0, 2)).toEqual(['bakery', ['Make the logo bigger']]);
	});
});

describe('a change of account or team', () => {
	const switchTo = (next: string) => {
		sender = next;
	};
	const two = {
		kind: 'send',
		parts: [part('Back to Einstein'), part('how large is the moon', { target: 'new', card_id: null, change: 'started' })]
	};
	const said = 'Back to Einstein and how large is the moon';

	// contract-test: supporting surface=gui.web assertions=conversation-routing.privacy.question
	it('during the privacy check: nothing is asked and nothing is sent', async () => {
		h.safe.mockImplementationOnce(async (words) => {
			switchTo('ben');
			return words;
		});
		await expect(routeSaid('Back to Einstein', [], 'talk')).rejects.toThrow('changed');
		expect(h.ask).not.toHaveBeenCalled();
		expect(h.sendParts).not.toHaveBeenCalled();
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.privacy.question
	it.each([null, 'moon'])('during the lookup: nothing is sent, card open: %s', async (open) => {
		if (open) nav.open = { kind: 'card', id: open, mode: 'chat' };
		h.route.mockResolvedValue({ kind: 'send', parts: [part('Back to Einstein')] });
		h.ask.mockImplementationOnce(async () => {
			switchTo('ben');
			return answered;
		});
		await expect(routeSaid('Back to Einstein', [], 'talk')).rejects.toThrow('changed');
		expect(h.sendParts).not.toHaveBeenCalled();
		expect(h.sendPartsToCard).not.toHaveBeenCalled();
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.target.two-requests
	it('between two halves: the second is not sent, and never for the next account', async () => {
		h.route.mockResolvedValue(two);
		h.sendParts.mockImplementationOnce(async () => switchTo('ben'));
		await expect(routeSaid(said, [], 'talk')).rejects.toThrow('changed');
		expect(h.sendParts).toHaveBeenCalledTimes(1);

		h.route.mockResolvedValue({ kind: 'send', parts: [part(said, { card_id: 'bens' })] });
		await routeSaid(said, [], 'talk');
		expect(h.ask).toHaveBeenCalledTimes(2);
		expect(h.sendParts.mock.calls[1].slice(0, 2)).toEqual(['bens', [said]]);
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.privacy.question
	it('hands the first sender on to the send path, which waits for sign-in and uploads', async () => {
		h.route.mockResolvedValue({ kind: 'send', parts: [part('Back to Einstein')] });
		await routeSaid('Back to Einstein', [], 'talk');
		const { sameSender } = h.sendParts.mock.calls[0][2] as { sameSender: () => boolean };
		expect(sameSender()).toBe(true);
		switchTo('ben');
		expect(sameSender()).toBe(false);
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.target.no-guess-writes
	it('after an open question: the next account does not send the words before it', async () => {
		h.route.mockResolvedValueOnce({ kind: 'ask', candidates: [] });
		await routeSaid('Make the logo bigger', [], 'talk');
		switchTo('ben');
		h.route.mockResolvedValueOnce({ kind: 'send', parts: [part('The bakery one', { card_id: 'bakery' })] });
		await routeSaid('The bakery one', [], 'talk');
		expect(h.sendParts.mock.calls[0].slice(0, 2)).toEqual(['bakery', ['The bakery one']]);
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.target.belongs
	it('before a correction: the next account does not move the sentence of the one before', async () => {
		h.route.mockResolvedValueOnce({ kind: 'send', parts: [part('Make the logo bigger')] });
		await routeSaid('Make the logo bigger', [], 'talk');
		switchTo('ben');
		h.route.mockResolvedValueOnce({
			kind: 'send', parts: [part('No, for the bakery', { card_id: 'bakery', change: 'corrected' })]
		});
		await routeSaid('No, for the bakery', [], 'talk');
		expect(h.sendParts.mock.calls[1].slice(0, 2)).toEqual(['bakery', ['No, for the bakery']]);
	});
});

describe('safeMoment', () => {
	const PRIVATE = { 'Ann Miller': '[NAME_1]', '+49 30 1234567': '[PHONE_1]', '12 Mill Lane, Bath': '[ADDRESS_1]' };
	const replaced = async (text: string) =>
		Object.entries(PRIVATE).reduce((left, [detail, standIn]) => left.replaceAll(detail, standIn), text);
	const card = (chat_id: string, title: string) => ({
		chat_id, title, line: 'Ann Miller, +49 30 1234567, 12 Mill Lane, Bath', project_id: null
	});
	const moment = {
		message: 'Move it to Friday\nand tell Ann Miller', safe_message: '', chat_open: false, picked_project: null,
		open_card: card('open', 'Dinner with\nAnn Miller'),
		cards: [card('call', 'Call +49 30 1234567'), card('moon', 'The moon')],
		projects: [{ id: 'home', name: 'House 12 Mill Lane, Bath' }, { id: 'work', name: 'Work' }]
	};

	// contract-test: supporting surface=gui.web assertions=conversation-routing.privacy.question
	it('lets no name, phone number or address of a title, line or project name leave the device', async () => {
		h.safe.mockImplementationOnce(replaced);
		h.mappings = [{ placeholder: '[NAME_1]', original: 'Ann Miller', type: 'PERSON_NAME' }];
		const safe = await safeMoment(moment);
		h.mappings = [];
		expect(h.safe).toHaveBeenCalledTimes(1);
		expect(safe?.safe_message).toBe('Move it to Friday\nand tell [NAME_1]');
		expect(safe?.open_card).toMatchObject({ chat_id: 'open', title: 'Dinner with [NAME_1]', line: null });
		expect(safe?.cards.map(({ title, line }) => [title, line])).toEqual([['Call [PHONE_1]', null], ['The moon', null]]);
		expect(safe?.projects.map(({ name }) => name)).toEqual(['House [ADDRESS_1]', 'Work']);
		// The core hides them everywhere in the question; like the own words they are no part of it.
		expect(safe?.hidden).toEqual([{ stand_in: '[NAME_1]', original: 'Ann Miller' }]);
		const leaves = JSON.stringify({ ...safe, message: '', hidden: [] });
		for (const detail of Object.keys(PRIVATE)) expect(leaves).not.toContain(detail);
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.privacy.question
	it('keeps the other cards in their places when no card is open', async () => {
		const safe = await safeMoment({ ...moment, open_card: null });
		expect(safe?.open_card).toBeNull();
		expect(safe?.cards.map(({ title }) => title)).toEqual(['Call +49 30 1234567', 'The moon']);
		expect(safe?.projects.map(({ name }) => name)).toEqual(['House 12 Mill Lane, Bath', 'Work']);
	});

	// contract-test: supporting surface=gui.web assertions=conversation-routing.privacy.question
	it('asks nothing when the check is not ready, fails, or no longer tells whose text is whose', async () => {
		h.projects.mockResolvedValue([{ project_id: 'home', name: 'House 12 Mill Lane, Bath' }]);
		h.safe.mockResolvedValueOnce(null);
		expect(await routeSaid('Back to Einstein', [], 'talk')).toBe(false);
		h.safe.mockRejectedValueOnce(new Error('detector stopped'));
		expect(await routeSaid('Back to Einstein', [], 'talk')).toBe(false);
		h.safe.mockImplementationOnce(async (text) => text.replace('\n', ' '));
		expect(await routeSaid('Back to Einstein', [], 'talk')).toBe(false);
		expect(h.safe).toHaveBeenCalledTimes(3);
		expect(h.question).not.toHaveBeenCalled();
		expect(h.ask).not.toHaveBeenCalled();

		h.safe.mockImplementationOnce(replaced);
		h.route.mockResolvedValue({ kind: 'send', parts: [part('Back to Einstein')] });
		await routeSaid('Back to Einstein', [], 'talk');
		expect(h.question).toHaveBeenCalledWith(
			expect.objectContaining({ projects: [{ id: 'home', name: 'House [ADDRESS_1]' }] })
		);
		h.projects.mockResolvedValue([]);
	});
});
