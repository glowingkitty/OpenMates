// contract-test-file: tooling
/** Whoever signs in never sees the chats of the visitor who used this browser before, also when a read was still on its way. */
import { readable, writable } from 'svelte/store';
import { afterEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
	const state = <T>(value: T): T => value;
	vi.stubGlobal('$state', Object.assign(state, { raw: state }));
	vi.stubGlobal('$effect', { root: () => () => {} });
	vi.stubGlobal('window', new EventTarget());
	vi.stubGlobal('document', new EventTarget());
	return { visitor: { here: false, refused: null }, guestChats: vi.fn(), accountChats: vi.fn(), loadProjects: vi.fn(async () => undefined) };
});
vi.mock('../shell/visitor.svelte', () => ({ visitor: h.visitor }));
vi.mock('../core/nav.svelte', () => ({ nav: { freshCardId: null }, landed: async () => undefined }));
vi.mock('@openmates/ui/src/services/anonymousChatStorage', () => ({ anonymousChatStorage: { getAllChats: h.guestChats } }));
vi.mock('@repo/ui', () => ({
	chatDB: { getAllChats: h.accountChats, getMessagesForChat: async () => [] },
	chatSyncService: new EventTarget(),
	userProfile: writable({}),
	websocketStatus: writable({ status: 'connected' }),
	phasedSyncState: writable({ initialSyncCompleted: false })
}));
vi.mock('@repo/ui/demo_chats', () => ({ isLegalChat: () => false, isPublicChat: () => false }));
vi.mock('@openmates/ui/src/stores/teamStore', () => ({ activeTeamId: readable(null) }));
vi.mock('@openmates/ui/src/stores/chatActivityStore', () => ({ runningChatIds: readable(new Set()) }));
vi.mock('@openmates/ui/src/services/chatMetadataCache', () => ({
	CHAT_METADATA_KEY_READY_EVENT: 'key-ready',
	chatMetadataCache: { getDecryptedMetadata: async () => null, invalidateChat: () => undefined }
}));
vi.mock('@openmates/ui/src/services/chatFirstMessageTitle', () => ({ knownMentionProjectName: () => null, loadFirstMessageDisplayTitle: async () => null }));
vi.mock('@openmates/ui/src/utils/chatDisplayTitle', () => ({ firstMessageDisplayTitle: () => '' }));
vi.mock('@openmates/ui/src/services/hiddenChatService', () => ({ hiddenChatService: {} }));
vi.mock('@openmates/ui/src/services/projectBrowserEvents', () => ({ PROJECTS_CHANGED_EVENT: 'projects' }));
vi.mock('./projectList.svelte', () => ({ projectOfChat: () => undefined, loadProjects: h.loadProjects }));
vi.mock('./projectListLinks', () => ({ hashId: async (id: string) => id }));
vi.mock('./cardName', () => ({ hasStandIn: () => false, withHiddenWords: (words: string) => words }));
vi.mock('./cardMetaState', () => ({ readCardDetails: async () => undefined }));
vi.mock('./nameFault', () => ({ noteLooks: () => undefined, reportNameless: async () => undefined }));
vi.mock('./firstMessage', () => ({ firstMessage: async () => '' }));

import { startTimeline, timeline } from './cards.svelte';

const chat = (id: string) => ({ chat_id: id, title: id, created_at: 1_790_000_000, updated_at: 1_790_000_000 });
/** An answer of the storage that comes when the test says so. */
function later<T>() {
	let come: (value: T) => void = () => undefined;
	const answer = new Promise<T>((done) => (come = done));
	return { answer, come };
}
const settle = () => new Promise((done) => setTimeout(done, 20));
const shown = () => timeline.all.map((card) => card.id);

let stop: () => void = () => undefined;
afterEach(() => {
	stop();
	h.visitor.here = false;
	vi.clearAllMocks();
});

it('a visitor sees the chats of this device, complete and without asking for projects', async () => {
	h.visitor.here = true;
	h.guestChats.mockResolvedValue([chat('visitor')]);
	stop = startTimeline();
	await settle();
	expect(shown()).toEqual(['visitor']);
	expect(timeline).toMatchObject({ ready: true, total: 1, complete: true });
	expect(h.accountChats).not.toHaveBeenCalled();
	expect(h.loadProjects).not.toHaveBeenCalled();
});

it.each([1, 60])('%i visitor chats that arrive after the sign-in are never shown to the account', async (count) => {
	const guest = later<unknown[]>();
	const account = later<unknown[]>();
	h.guestChats.mockReturnValue(guest.answer);
	h.accountChats.mockReturnValue(account.answer);
	h.visitor.here = true;
	startTimeline()();
	h.visitor.here = false;
	stop = startTimeline();
	guest.come(Array.from({ length: count }, (_, i) => chat(`visitor-${i}`)));
	await settle();
	expect(shown(), 'nothing of the visitor').toEqual([]);
	expect(timeline.ready, 'the list of the account is not known yet').toBe(false);
	account.come([chat('account')]);
	await settle();
	expect(shown()).toEqual(['account']);
});

it('what arrives after the timeline closed is dropped', async () => {
	const guest = later<unknown[]>();
	h.guestChats.mockReturnValue(guest.answer);
	h.visitor.here = true;
	startTimeline()();
	guest.come([chat('visitor')]);
	await settle();
	expect(shown()).toEqual([]);
	expect(timeline.ready).toBe(false);
});
