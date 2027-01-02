/** Where words go that are said with no card open: into a chat of their own, or into the conversation. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Consent = { state: 'granted' | 'declined' | 'unknown'; orchestratorChatId: string | null };
const h = vi.hoisted(() => ({
	nav: { drawer: false, inCall: false, freshCardId: null as string | null },
	routing: { consent: null as boolean | null, last: null as { phase: string; parts: { target: string }[] } | null },
	call: { status: 'idle', chatId: null as string | null },
	stored: null as Consent | null,
	send: vi.fn(),
	route: vi.fn(),
	inCall: vi.fn(),
	onDevice: vi.fn()
}));
const readable = (value: () => unknown): unknown => ({ subscribe: (run: (now: unknown) => void) => (run(value()), () => {}) });
vi.mock('@openmates/ui/src/services/db', () => ({ chatDB: { getChat: async () => null, getMessagesForChat: async () => [] } }));
vi.mock('@openmates/ui/src/services/chatSyncService', () => ({ chatSyncService: new EventTarget() }));
vi.mock('@openmates/ui/src/services/authenticatedChatMessageWindow', () => ({ fetchAuthenticatedChatMessageWindow: vi.fn() }));
vi.mock('@openmates/ui/src/services/rustCore/crypto/orchestrationOps', () => ({ orchestrationParseEvent: vi.fn() }));
vi.mock('@openmates/ui/src/services/voiceCall', () => ({ voiceCallController: readable(() => h.call) }));
vi.mock('@openmates/ui/src/stores/userProfile', () => ({ userProfile: readable(() => ({ user_id: 'anna' })) }));
vi.mock('@openmates/ui/src/services/projectService', () => ({ listProjects: async () => [] }));
vi.mock('@openmates/ui/src/services/localAgentChat', () => ({ startLocalAgentChat: vi.fn() }));
vi.mock('../input/localAgents.svelte', () => ({ localAgents: { chosen: null } }));
vi.mock('../shell/confirmed', () => ({ signInConfirmed: async () => true }));
vi.mock('../core/nav.svelte', () => ({ nav: h.nav }));
vi.mock('../data/routing.svelte', () => ({ routeSaid: h.route, routing: h.routing }));
vi.mock('../input/composerSend', () => ({ sendParts: h.send }));
vi.mock('./consentLink', () => ({ readConsent: async () => h.stored, sendConsent: vi.fn(), watchConsent: async () => {} }));
vi.mock('./items', () => ({ buildItems: async () => [] }));
vi.mock('./sayInCall', () => ({ sayInCall: h.inCall }));
vi.mock('./ready', () => ({
	conversationOnDevice: h.onDevice,
	rememberSender: () => () => true,
	stopIfChanged: vi.fn(),
	watchSync: vi.fn()
}));

const POINTER = 'openmates.timeline.conversation.chat.anna';
const kept = new Map<string, string>();
const chats = (): string[] => h.send.mock.calls.map(([chatId]) => chatId as string);

/** The module keeps what it knows between calls, so every test opens the page anew. */
async function open(remembered: string | null, consent: Consent | null = null): Promise<typeof import('./api.svelte')> {
	vi.resetModules();
	kept.clear();
	if (remembered) kept.set(POINTER, remembered);
	h.stored = consent;
	return import('./api.svelte');
}

describe('words said with no card open', () => {
	beforeEach(() => {
		vi.stubGlobal('$state', <T>(value: T): T => value);
		vi.stubGlobal('window', new EventTarget());
		vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value) });
		for (const mock of [h.send, h.route, h.inCall, h.onDevice]) mock.mockReset();
		h.send.mockImplementation(async (_chat: string, _parts: unknown[], hooks?: { onLocalMessage?: () => void }) => hooks?.onLocalMessage?.());
		h.onDevice.mockImplementation(async (currentId: () => string | null) => currentId());
		h.route.mockResolvedValue(false);
		h.inCall.mockResolvedValue(true);
		Object.assign(h.nav, { drawer: false, inCall: false, freshCardId: null });
		Object.assign(h.routing, { consent: null, last: null });
		Object.assign(h.call, { status: 'idle', chatId: null });
	});

	// contract-test: tooling
	it.each([
		['switched off', null],
		['not answered', { state: 'unknown', orchestratorChatId: null } as Consent],
		['declined', { state: 'declined', orchestratorChatId: 'talk' } as Consent]
	])('start a chat each on the timeline, and none becomes the conversation (orchestrator %s)', async (_name, consent) => {
		const { say, conversationChatId } = await open(null, consent);
		const before = conversationChatId();
		await say('Herbs for the balcony');
		expect(h.nav.freshCardId, 'its card is the large one').toBe(chats()[0]);
		await say('How do bees find their way?');
		await say('', [new File(['x'], 'plan.png')]);
		expect(new Set(chats()).size).toBe(3);
		expect(chats()).not.toContain('talk');
		expect(conversationChatId()).toBe(consent?.orchestratorChatId ?? before);
		expect(h.route).not.toHaveBeenCalled();
	});

	// contract-test: tooling
	it('no longer go into a chat that was remembered before, which stays the conversation', async () => {
		const { say, conversationChatId } = await open('herbs');
		await say('How do bees find their way?');
		expect(chats()).not.toContain('herbs');
		expect(conversationChatId()).toBe('herbs');
	});

	// contract-test: tooling
	it('go into the open conversation, and the first ones start it', async () => {
		const { say, conversationChatId } = await open(null);
		h.nav.drawer = true;
		await say('Good morning');
		await say('And tomorrow?');
		expect(new Set(chats()).size).toBe(1);
		expect(conversationChatId()).toBe(chats()[0]);
		expect(h.nav.freshCardId).toBeNull();
	});

	// contract-test: tooling
	it('go into the conversation when it is closed while they are on their way', async () => {
		const { say } = await open('talk');
		h.nav.drawer = true;
		const sent = say('Good morning');
		h.nav.drawer = false;
		await sent;
		expect(chats()).toEqual(['talk']);
	});

	// contract-test: tooling
	it('go into a call, and files into its conversation', async () => {
		const { say } = await open('talk');
		h.nav.inCall = true;
		Object.assign(h.call, { status: 'live', chatId: 'talk' });
		await say('And tomorrow?');
		expect(h.inCall.mock.calls[0].slice(0, 2)).toEqual(['talk', 'And tomorrow?']);
		expect(h.send).not.toHaveBeenCalled();
		await say('', [new File(['x'], 'plan.png')]);
		expect(chats()).toEqual(['talk']);
	});

	describe('with a yes to the orchestrator', () => {
		const yes: Consent = { state: 'granted', orchestratorChatId: 'talk' };

		// contract-test: tooling
		it('are sent by the route it finds', async () => {
			const { say } = await open(null, yes);
			h.route.mockResolvedValue(true);
			await say('Back to the herbs');
			expect(h.route).toHaveBeenCalledWith('Back to the herbs', [], 'talk', expect.any(Function));
			expect(h.send).not.toHaveBeenCalled();
		});

		// contract-test: tooling
		it.each([
			['asks which card is meant', { phase: 'asking', parts: [] }],
			['answers itself', { phase: 'routed', parts: [{ target: 'conversation' }] }]
		])('stay in the conversation when it %s', async (_name, last) => {
			const { say } = await open(null, yes);
			h.route.mockImplementation(async () => ((h.routing.last = last), false));
			await say('What did we do today?');
			expect(chats()).toEqual(['talk']);
		});

		// contract-test: tooling
		it('start a chat of their own when it cannot decide', async () => {
			const { say, conversationChatId } = await open(null, yes);
			await say('How do bees find their way?');
			expect(chats()).not.toContain('talk');
			expect(conversationChatId()).toBe('talk');
		});

		// contract-test: tooling
		it('start a chat of their own when the conversation is gone, and it does not become the new one', async () => {
			const { say, conversationChatId } = await open(null, yes);
			h.onDevice.mockResolvedValue(null);
			await say('How do bees find their way?');
			expect(h.route).not.toHaveBeenCalled();
			expect(conversationChatId()).toBe('talk');
		});
	});
});
