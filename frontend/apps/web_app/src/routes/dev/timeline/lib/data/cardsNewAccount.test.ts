// contract-test-file: tooling
/** An account without cards: the page counts as read only once it is known whether the account has chats at all. */
import { readable, writable } from 'svelte/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
	const state = <T>(value: T): T => value;
	vi.stubGlobal('$state', Object.assign(state, { raw: state }));
	vi.stubGlobal('$effect', { root: () => () => {} });
	vi.stubGlobal('window', new EventTarget());
	vi.stubGlobal('document', new EventTarget());
	return { sync: Object.assign(new EventTarget(), { sendLoadMoreChats: vi.fn(async (_offset: number) => undefined) }), visitor: { here: false, refused: null }, accountChats: vi.fn(async () => [] as unknown[]), savedMessages: vi.fn(async () => []), names: vi.fn(async () => null), details: vi.fn(async () => undefined), faults: vi.fn(async (_rows: { chat: { chat_id: string } }[]) => undefined), secret: { chats: [] as unknown[], messages: [] as unknown[] } };
});
vi.mock('../shell/visitor.svelte', () => ({ visitor: h.visitor }));
vi.mock('../core/nav.svelte', () => ({ nav: { freshCardId: null }, landed: async () => undefined }));
vi.mock('@openmates/ui/src/services/anonymousChatStorage', () => ({ anonymousChatStorage: { getAllChats: async () => [] } }));
vi.mock('@repo/ui', () => ({
	chatDB: { getAllChats: h.accountChats, getMessagesForChat: h.savedMessages },
	chatSyncService: h.sync,
	userProfile: writable({}),
	websocketStatus: writable({ status: 'connected' }),
	phasedSyncState: writable({ initialSyncCompleted: false })
}));
vi.mock('@repo/ui/demo_chats', () => ({ isLegalChat: () => false, isPublicChat: () => false }));
vi.mock('@openmates/ui/src/stores/teamStore', () => ({ activeTeamId: writable(null) }));
vi.mock('@openmates/ui/src/stores/chatActivityStore', () => ({ runningChatIds: readable(new Set()) }));
vi.mock('@openmates/ui/src/services/chatMetadataCache', () => ({
	CHAT_METADATA_KEY_READY_EVENT: 'key-ready',
	chatMetadataCache: { getDecryptedMetadata: h.names, invalidateChat: () => undefined }
}));
vi.mock('@openmates/ui/src/services/chatFirstMessageTitle', () => ({ knownMentionProjectName: () => null, loadFirstMessageDisplayTitle: async () => null }));
vi.mock('@openmates/ui/src/utils/chatDisplayTitle', () => ({ firstMessageDisplayTitle: ([first]: { content: string }[]) => first.content }));
vi.mock('@openmates/ui/src/services/hiddenChatService', () => ({ hiddenChatService: {} }));
vi.mock('@openmates/ui/src/services/projectBrowserEvents', () => ({ PROJECTS_CHANGED_EVENT: 'projects' }));
vi.mock('./projectList.svelte', () => ({ projectOfChat: () => undefined, loadProjects: async () => undefined, forgetProjects: () => undefined }));
vi.mock('./projectListLinks', () => ({ hashId: async (id: string) => id }));
vi.mock('./cardName', () => ({ hasStandIn: () => false, withHiddenWords: (words: string) => words }));
vi.mock('./cardMetaState', () => ({ readCardDetails: h.details }));
vi.mock('./nameFault', () => ({ noteLooks: () => undefined, reportNameless: h.faults }));
vi.mock('./firstMessage', () => ({ firstMessage: async () => '' }));

vi.mock('./refusal', () => ({ readRefusal: h.details }));
vi.mock('@openmates/ui/src/services/incognitoChatService', () => ({
	incognitoChatService: { getAllChats: async () => h.secret.chats, getMessagesForChat: async () => h.secret.messages }
}));

import { phasedSyncState, userProfile, websocketStatus } from '@repo/ui';
import { forgetTimeline, startTimeline, timeline } from './cards.svelte';

const synced = phasedSyncState as unknown as ReturnType<typeof writable<{ initialSyncCompleted: boolean }>>;
const profile = userProfile as unknown as ReturnType<typeof writable<object>>;
const line = websocketStatus as unknown as ReturnType<typeof writable<{ status: string }>>;
const settle = () => vi.advanceTimersByTimeAsync(200);
const answer = (detail: object): void => {
	h.sync.dispatchEvent(new CustomEvent('load_more_chats_ready', { detail: { offset: h.sync.sendLoadMoreChats.mock.calls[0][0], chats: [], has_more: false, ...detail } }));
};

let stop: () => void = () => undefined;
beforeEach(() => vi.useFakeTimers());
afterEach(async () => {
	stop();
	// A question the server never answered ends here and not in the next test.
	await vi.advanceTimersByTimeAsync(10_000);
	forgetTimeline();
	synced.set({ initialSyncCompleted: false });
	profile.set({});
	line.set({ status: 'connected' });
	vi.useRealTimers();
	vi.clearAllMocks();
});

async function begin(): Promise<void> {
	stop = startTimeline();
	synced.set({ initialSyncCompleted: true });
	await settle();
}

it('waits for the number of chats, so a new account never sees the suggestions before its start picture', async () => {
	await begin();
	expect(timeline.ready).toBe(false);
	expect(h.sync.sendLoadMoreChats).toHaveBeenCalledOnce();
	answer({ total_count: 0 });
	await settle();
	expect(timeline).toMatchObject({ ready: true, total: 0, error: null });
});

it('asks nothing when the number is known already', async () => {
	profile.set({ total_chat_count: 0 });
	await begin();
	expect(timeline).toMatchObject({ ready: true, total: 0 });
	expect(h.sync.sendLoadMoreChats).not.toHaveBeenCalled();
});

it('does not wait for a server that stays silent', async () => {
	await begin();
	await vi.advanceTimersByTimeAsync(3_000);
	expect(timeline).toMatchObject({ ready: true, total: null });
});

it('opens at once without a connection', async () => {
	line.set({ status: 'disconnected' });
	await begin();
	expect(timeline).toMatchObject({ ready: true, total: null, error: null });
	expect(h.sync.sendLoadMoreChats).not.toHaveBeenCalled();
});
