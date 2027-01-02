// contract-test-file: tooling
/**
 * Words typed or dictated in an open chat go into exactly that chat: nothing decides about them.
 * The real send path (input/send.ts) and the real `say()` run here, with the person's yes to the
 * orchestrator given. Dictated words stand in the field and leave through the same send.
 */
import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	nav: { drawer: false, inCall: false, typing: true, open: null as { kind: string; id: string } | null, freshCardId: null as string | null },
	routing: { consent: true as boolean | null, last: null },
	names: false,
	agents: { chosen: null as Record<string, string> | null },
	startAgent: vi.fn(),
	toCard: vi.fn(),
	route: vi.fn(),
	send: vi.fn(),
	inCall: vi.fn()
}));
const readable = (value: unknown): unknown => ({ subscribe: (run: (now: unknown) => void) => (run(value), () => {}) });
vi.mock('@openmates/ui/src/services/db', () => ({ chatDB: { getChat: async () => null, getMessagesForChat: async () => [] } }));
vi.mock('@openmates/ui/src/services/chatSyncService', () => ({ chatSyncService: new EventTarget() }));
vi.mock('@openmates/ui/src/services/authenticatedChatMessageWindow', () => ({ fetchAuthenticatedChatMessageWindow: vi.fn() }));
vi.mock('@openmates/ui/src/services/rustCore/crypto/orchestrationOps', () => ({ orchestrationParseEvent: vi.fn() }));
vi.mock('@openmates/ui/src/services/voiceCall', () => ({ voiceCallController: readable({ status: 'idle', chatId: null }) }));
vi.mock('@openmates/ui/src/stores/userProfile', () => ({ userProfile: readable({ user_id: 'anna' }) }));
vi.mock('@openmates/ui/src/services/projectService', () => ({ listProjects: async () => [] }));
vi.mock('@openmates/ui/src/services/localAgentChat', () => ({ startLocalAgentChat: h.startAgent }));
vi.mock('../input/localAgents.svelte', () => ({ localAgents: h.agents }));
vi.mock('../shell/confirmed', () => ({ signInConfirmed: async () => true }));
vi.mock('../core/nav.svelte', () => ({ nav: h.nav }));
vi.mock('../data/routing.svelte', () => ({ routeSaid: h.route, routing: h.routing, namesAnotherCard: async () => h.names }));
vi.mock('../card/api', () => ({ sendPartsToCard: h.toCard }));
vi.mock('../card/peers', () => ({ loadConversation: () => import('./api.svelte') }));
vi.mock('../input/composerSend', () => ({ sendParts: h.send, CannotAddError: class extends Error {}, NotSentError: class extends Error {}, wordsOnly: (parts: string[]) => parts.join(' ') }));
vi.mock('../input/inputState.svelte', () => ({
	input: { attachments: [], onTheWay: [], notSent: null, overResult: false, about: null, plusOpen: false, modelOpen: false },
	showToast: vi.fn()
}));
vi.mock('../input/dictation.svelte', () => ({ dictation: { active: false } }));
vi.mock('../input/privateDetails.svelte', () => ({ sendingWords: () => () => {} }));
vi.mock('../input/modelChoice', () => ({ routeText: (words: string) => words }));
vi.mock('../shell/visitor.svelte', () => ({ visitor: { here: false }, NeedsAccountError: class extends Error {} }));
vi.mock('../draw/handoff', () => ({ drawingSent: vi.fn() }));
vi.mock('../draw/ink.svelte', () => ({ ink: { handedOff: false } }));
vi.mock('./consentLink', () => ({
	readConsent: async () => ({ state: 'granted', orchestratorChatId: 'talk' }),
	sendConsent: vi.fn(),
	watchConsent: async () => {}
}));
vi.mock('./items', () => ({ buildItems: async () => [] }));
vi.mock('./sayInCall', () => ({ sayInCall: h.inCall }));
vi.mock('./ready', () => ({
	conversationOnDevice: async (currentId: () => string | null) => currentId(),
	rememberSender: () => () => true,
	stopIfChanged: vi.fn(),
	watchSync: vi.fn()
}));

vi.stubGlobal('$state', <T>(value: T): T => value);
vi.stubGlobal('window', new EventTarget());
vi.stubGlobal('localStorage', { getItem: () => 'talk', setItem: () => {} });
const { submit } = await import('../input/send');

beforeEach(() => {
	for (const mock of [h.toCard, h.route, h.send, h.inCall]) mock.mockReset();
	h.route.mockResolvedValue(true);
	h.nav.open = { kind: 'card', id: 'soup' };
});

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.open-card
it.each([
	['ordinary words', false, 'Can it be frozen?'],
	['words that name another card', true, 'Back to Einstein']
])('an open chat gets exactly the words, and no one decides about them: %s', async (_name, names, words) => {
	h.names = names;
	await submit([words], { html: words, files: [] });
	expect(h.route, 'nothing is routed').not.toHaveBeenCalled();
	expect(h.toCard.mock.calls).toEqual([['soup', [words]]]);
	expect(h.send).not.toHaveBeenCalled();
});

it('without an open chat the orchestrator is asked', async () => {
	h.nav.open = null;
	h.names = false;
	await submit(['Can it be frozen?'], { html: '', files: [] });
	expect(h.route).toHaveBeenCalledTimes(1);
	expect(h.toCard).not.toHaveBeenCalled();
});

// contract-test: supporting surface=gui.web assertions=projects.local-agents.regular-chat
it('a chosen agent on the own computer gets a new chat with the words, and no one else is asked', async () => {
	h.nav.open = null;
	h.agents.chosen = { agent: 'claude', projectId: 'garden', sourceId: 'laptop', computer: 'Studio laptop', folder: 'garden-website' };
	h.startAgent.mockResolvedValue('new-chat');
	await submit(['Add a watering plan'], { html: '', files: [] });
	expect(h.startAgent.mock.calls).toEqual([['claude', h.agents.chosen, 'Add a watering plan']]);
	expect(h.nav.freshCardId, 'its card is the large one').toBe('new-chat');
	expect(h.route).not.toHaveBeenCalled();
	expect(h.send, 'no OpenMates model is asked').not.toHaveBeenCalled();
	h.agents.chosen = null;
});
