// figma-visual-proof: not-required (address handling, nothing visual changes)
// contract-test-file: tooling
/** Where the links of answers lead in the timeline. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
	vi.stubGlobal('$state', <T>(value: T): T => value);
	return { go: vi.fn(), openChatOf: vi.fn(), openAppPage: vi.fn(), setPair: vi.fn() };
});
vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn() }));
// The runner does not find a file of the package by its name alone; this is the real one.
vi.mock('@openmates/ui/src/services/deepLinkHandler', () => import('../../../../../../../../packages/ui/src/services/deepLinkHandler'));
vi.mock('../core/nav.svelte', () => ({ go: h.go, openChatOf: h.openChatOf, glide: vi.fn() }));
vi.mock('@openmates/ui/src/stores/serverStatusStore', () => ({ markPendingGiftCardRedemption: vi.fn() }));
vi.mock('@openmates/ui/src/stores/pairSessionStore', () => ({ pendingPairToken: { set: h.setPair } }));
vi.mock('../settings/appPage', () => ({ openAppPage: h.openAppPage }));

const { follow, openSettings, runTargetOf, targetOf } = await import('./links');

beforeEach(() => vi.clearAllMocks());

describe('the target of a link', () => {
	it('knows chats, projects and pages of Settings', () => {
		expect(targetOf('#chat-id=c1&message-id=m1')).toEqual({ kind: 'chat', id: 'c1' });
		expect(targetOf('#project-id=p%201')).toEqual({ kind: 'project', id: 'p 1' });
		expect(targetOf('#settings/privacy')).toEqual({ kind: 'settings', page: 'privacy' });
	});
	it('opens the chat of a team and the apps here, never in the old app', () => {
		expect(targetOf('#chat-id=c1&team-id=t1')).toEqual({ kind: 'chat', id: 'c1' });
		expect(targetOf('#apps/all')).toEqual({ kind: 'settings', page: 'apps' });
		expect(targetOf('#gift-card=nonsense')).toEqual({ kind: 'none' });
		expect(targetOf('#gift-card=ABCD-EFGH-2345')).toEqual({ kind: 'gift', code: 'ABCD-EFGH-2345' });
	});
	it('leads the way back from connecting an account to that app\'s page, success or refusal', () => {
		expect(targetOf('#settings/apps/design', '?oauth_handoff_id=h1')).toEqual({ kind: 'settings', page: 'apps/design' });
		expect(targetOf('#settings/apps/calendar', '?oauth_error=access_denied')).toEqual({ kind: 'settings', page: 'apps/calendar' });
		expect(targetOf('#settings/apps/mail', '?error=access_denied')).toEqual({ kind: 'settings', page: 'apps/mail' });
		expect(targetOf('#settings/apps/design', '')).toEqual({ kind: 'settings', page: 'apps' });
	});
	it('knows the places of projects, tasks and workflows', () => {
		expect(targetOf('#projects&quick-create=doc')).toEqual({ kind: 'view', view: 'projects' });
		expect(targetOf('#tasks')).toEqual({ kind: 'view', view: 'tasks' });
		expect(targetOf('#task-id=t1')).toEqual({ kind: 'task', id: 't1' });
		expect(targetOf('#workflows')).toEqual({ kind: 'view', view: 'workflows' });
		expect(targetOf('#workflow-id=w1&workflow-tab=runs&run-id=r1')).toEqual({ kind: 'run', workflowId: 'w1', runId: 'r1' });
		expect(targetOf('#workflow-id=w1')).toEqual({ kind: 'workflow', id: 'w1' });
	});
	it('is nothing for any other address', () => {
		expect(['', '#', '#top'].map(targetOf)).toEqual(Array(3).fill(undefined));
	});
});

describe('the link to the run of a workflow', () => {
	it('names the workflow and its run', () => {
		expect(runTargetOf('/workflows#workflow-id=w1&workflow-tab=runs&run-id=r1&workflow-name=Rain+check')).toEqual({ kind: 'run', workflowId: 'w1', runId: 'r1' });
	});
	it('is nothing for any other address', () => {
		expect([null, '', '/workflows', '/workflows#run-id=r1', 'https://example.org/workflows#workflow-id=w1', '#chat-id=c1'].map(runTargetOf)).toEqual(Array(6).fill(undefined));
	});
	it('opens the runs of the workflow here', () => {
		follow({ kind: 'run', workflowId: 'w1', runId: 'r1' });
		expect(h.go).toHaveBeenCalledWith({ view: 'workflow', workflowId: 'w1', workflowTab: 'runs', open: null }, expect.anything());
	});
});

describe('the pairing link', () => {
	// contract-test: tooling
	it('names the token, in capitals, and follows to the confirmation page without allowing anything', () => {
		expect(targetOf('#pair=a3fx9k')).toEqual({ kind: 'pair', token: 'A3FX9K' });
		const store = new Map<string, string>([['pendingDeepLink', '#pair=A3FX9K']]);
		vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, removeItem: (k: string) => store.delete(k) });
		follow({ kind: 'pair', token: 'A3FX9K' });
		expect(store.has('pendingDeepLink')).toBe(false);
		expect(h.setPair).toHaveBeenCalledWith('A3FX9K');
		expect(h.go).toHaveBeenCalledWith({ view: 'settings', open: null }, expect.anything());
	});
});

describe('the address of a result', () => {
	// contract-test: tooling
	it('opens the chat that holds it, and says "not found" for a result that cannot be opened', () => {
		expect(targetOf('#chat-id=c1&embed-id=e1')).toEqual({ kind: 'chat', id: 'c1' });
		expect(targetOf('#embed-id=e1')).toEqual({ kind: 'none' });
	});
});

describe('following it', () => {
	it('opens a chat and a project here', () => {
		follow({ kind: 'chat', id: 'c1' });
		expect(h.openChatOf).toHaveBeenCalledWith('c1');
		follow({ kind: 'project', id: 'p1' });
		expect(h.go).toHaveBeenCalledWith({ view: 'project', projectId: 'p1', open: null });
	});
	it('opens a page of Settings in the new frame, every page of the current app included', () => {
		openSettings('interface/font');
		expect(h.go).toHaveBeenCalledWith({ view: 'settings', open: null }, expect.anything());
		expect(h.openAppPage).not.toHaveBeenCalled();
		h.go.mockClear();
		openSettings('billing/buy-credits');
		expect(h.go).toHaveBeenCalledWith({ view: 'settings', open: null }, expect.anything());
		expect(h.openAppPage).not.toHaveBeenCalled();
	});
});
