// contract-test-file: tooling
/**
 * Names of famous people may be read by the AI, but not from words sent during a call: what
 * `sendParts` asks of the app's send path (sendHandlers.lifecycle.test.ts holds what that path
 * then does with such a name).
 */
import { beforeEach, expect, test, vi } from 'vitest';

const nav = vi.hoisted(() => ({ inCall: false }));
const handleSend = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => true));
vi.mock('../core/nav.svelte', () => ({ nav }));
vi.mock('@openmates/ui/node_modules/@tiptap/core/dist/index.js', () => ({
	Editor: class {
		state = { doc: { content: { size: 2 }, descendants: () => {} } };
		commands = { insertContentAt: () => true };
		on(): void {}
		off(): void {}
		destroy(): void {}
	}
}));
vi.mock('@openmates/ui/src/components/enter_message/editorConfig', () => ({ getEditorExtensions: () => [] }));
vi.mock('@openmates/ui/src/components/enter_message/handlers/sendHandlers', () => ({ handleSend }));
vi.mock('@openmates/ui/src/services/preparedPrivacyForSend', () => ({ warmPersonalPrivacyForSend: () => {} }));
vi.mock('@openmates/ui/src/services/sendPrivacyPrewarm', () => ({ requestReceiptAtSend: () => {} }));
vi.mock('@openmates/ui/src/components/enter_message/fileHandlers', () => ({ processFiles: vi.fn() }));
vi.mock('@repo/ui', async () => {
	const { writable } = await import('svelte/store');
	return {
		userProfile: writable({ user_id: 'u1' }),
		text: writable((key: string) => key),
		notificationStore: { error: vi.fn() }
	};
});
vi.mock('@openmates/ui/src/stores/teamStore', () => ({
	getActiveTeamContextSnapshot: () => ({ teamId: null, epoch: 0 }),
	isActiveTeamContext: () => true
}));
vi.mock('../shell/visitor.svelte', () => ({ visitor: { here: false }, NeedsAccountError: class extends Error {} }));
vi.mock('@openmates/ui/src/services/localAgentChat', () => ({ localAgentOf: async () => null, sendToLocalAgent: vi.fn() }));
vi.mock('./finishedBefore', () => ({}));
vi.mock('../chat/refused.svelte', () => ({}));
vi.mock('./privateDetails.svelte', () => ({ sharedIds: async () => new Set<string>() }));
vi.mock('./quietNotices', () => ({
	quietly: async (_texts: string[], work: () => Promise<boolean>) => ({ result: await work(), said: [] })
}));
vi.mock('./waitsBehind', () => ({ waitAtMost: () => () => {} }));
vi.mock('./settingsRest', () => ({
	settingsReady: async () => {},
	afresh: async () => {},
	tellChecking: () => () => {},
	watchSettings: () => ({ moved: () => false, end: () => {} })
}));

import { sendParts } from './composerSend';

/** The last argument of the send path: how it treats what it finds. */
const askedFor = (): unknown => handleSend.mock.calls.at(-1)?.at(-1);

// The send path leaves its steps there; the test runs without a browser.
beforeEach(() => vi.stubGlobal('window', {}));
beforeEach(() => handleSend.mockClear());

// contract-test: tooling
test('outside a call the name of a famous person stays readable', async () => {
	nav.inCall = false;
	await sendParts('chat', ['When was Albert Einstein born?']);
	expect(askedFor()).toMatchObject({ knownPeopleStayVisible: true });
});

// contract-test: tooling
test('during a call every name is hidden, a famous one too', async () => {
	nav.inCall = true;
	await sendParts('chat', ['When was Albert Einstein born?']);
	expect(handleSend).toHaveBeenCalledTimes(1);
	expect(askedFor()).toMatchObject({ knownPeopleStayVisible: false });
});
