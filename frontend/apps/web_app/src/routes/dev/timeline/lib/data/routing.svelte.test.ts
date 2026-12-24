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
	safe: vi.fn(async (words: string): Promise<string | null> => words),
	question: vi.fn(async (moment: { safe_message: string }) => ({ sentence: moment.safe_message }))
}));

vi.mock('@openmates/ui/src/services/projectService', () => ({ listProjects: async () => [] }));
vi.mock('@openmates/ui/src/components/enter_message/handlers/sendHandlers', () => ({
	redactTextForRouting: h.safe
}));
vi.mock('@openmates/ui/src/services/rustCore/crypto/orchestratorRouteOps', () => ({
	orchestratorRoute: h.route,
	orchestratorRouteQuestion: h.question,
	orchestratorNamesAnotherCard: async () => true
}));
vi.mock('../card/api', () => ({ sendPartsToCard: h.sendPartsToCard }));
vi.mock('../input/composerSend', () => ({ sendParts: h.sendParts }));
vi.mock('./cards.svelte', () => ({
	timeline: { all: [] },
	cardById: (id: string) => ({ id, title: id, source: 'chat', state: 'done', time: 0 })
}));
vi.mock('./consent.svelte', () => ({ readConsent: h.consent }));
vi.mock('./nowCard.svelte.ts', () => ({ nowCard: () => null, pickedProject: () => null }));
vi.mock('./routeQuestion', () => ({ askWhere: h.ask }));

import { nav } from '../core/nav.svelte';
import { namesAnotherCard, onRouted, routeSaid, routing } from './routing.svelte';

const part = (text: string, over: object = {}) => ({
	text, target: 'card', card_id: 'einstein', project_id: null, change: 'moves', ...over
});
const answered = { state: 'answered', answers: {} };

beforeEach(() => {
	vi.clearAllMocks();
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
		expect(h.sendPartsToCard).toHaveBeenCalledWith('moon', ['Back to Einstein']);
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

	// contract-test: supporting surface=gui.web assertions=conversation-routing.target.open-card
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
		h.route.mockResolvedValueOnce({ kind: 'ask' });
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
