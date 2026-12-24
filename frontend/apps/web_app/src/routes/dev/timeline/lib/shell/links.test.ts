// contract-test-file: tooling
/** Where the links of answers lead in the timeline. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
	vi.stubGlobal('$state', <T>(value: T): T => value);
	return { go: vi.fn(), openChatOf: vi.fn(), openAppPage: vi.fn() };
});
vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn() }));
// The runner does not find a file of the package by its name alone; this is the real one.
vi.mock('@openmates/ui/src/services/deepLinkHandler', () => import('../../../../../../../../packages/ui/src/services/deepLinkHandler'));
vi.mock('../core/nav.svelte', () => ({ go: h.go, openChatOf: h.openChatOf, glide: vi.fn() }));
vi.mock('../settings/appPage', () => ({ openAppPage: h.openAppPage }));

const { follow, openSettings, targetOf } = await import('./links');

beforeEach(() => vi.clearAllMocks());

describe('the target of a link', () => {
	it('knows chats, projects and pages of Settings', () => {
		expect(targetOf('#chat-id=c1&message-id=m1')).toEqual({ kind: 'chat', id: 'c1' });
		expect(targetOf('#project-id=p%201')).toEqual({ kind: 'project', id: 'p 1' });
		expect(targetOf('#settings/privacy')).toEqual({ kind: 'settings', page: 'privacy' });
	});
	it('leaves the chat of a team and the apps to the current app', () => {
		expect(targetOf('#chat-id=c1&team-id=t1')?.kind).toBe('app');
		expect(targetOf('#apps/all')?.kind).toBe('app');
	});
	it('is nothing for any other address', () => {
		expect(['', '#', '#top', '#signup/basics', '#pair=ABC123'].map(targetOf)).toEqual(Array(5).fill(undefined));
	});
});

describe('following it', () => {
	it('opens a chat and a project here', () => {
		follow({ kind: 'chat', id: 'c1' });
		expect(h.openChatOf).toHaveBeenCalledWith('c1');
		follow({ kind: 'project', id: 'p1' });
		expect(h.go).toHaveBeenCalledWith({ view: 'project', projectId: 'p1', open: null });
	});
	it('opens the page of Settings that is here, every other one in the current app', () => {
		openSettings('interface/font');
		expect(h.go).toHaveBeenCalledWith({ view: 'settings', open: null }, expect.anything());
		expect(h.openAppPage).not.toHaveBeenCalled();
		openSettings('billing/buy-credits');
		expect(h.openAppPage).toHaveBeenCalledWith('billing/buy-credits');
	});
});
