// contract-test-file: tooling
/** Incognito chats stand in the timeline while they exist and are looked up nowhere but in this browser tab. */
import { get, readable, writable } from 'svelte/store';
import { afterEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
	const state = <T>(value: T): T => value;
	vi.stubGlobal('$state', Object.assign(state, { raw: state }));
	vi.stubGlobal('$effect', { root: () => () => {} });
	vi.stubGlobal('window', new EventTarget());
	vi.stubGlobal('document', new EventTarget());
	return { visitor: { here: false, refused: null }, accountChats: vi.fn(async () => [] as unknown[]), savedMessages: vi.fn(async () => []), names: vi.fn(async () => null), details: vi.fn(async () => undefined), faults: vi.fn(async (_rows: { chat: { chat_id: string } }[]) => undefined), secret: { chats: [] as unknown[], messages: [] as unknown[] } };
});
vi.mock('../shell/visitor.svelte', () => ({ visitor: h.visitor }));
vi.mock('../core/nav.svelte', () => ({ nav: { freshCardId: null }, landed: async () => undefined }));
vi.mock('@openmates/ui/src/services/anonymousChatStorage', () => ({ anonymousChatStorage: { getAllChats: async () => [] } }));
vi.mock('@repo/ui', () => ({
	chatDB: { getAllChats: h.accountChats, getMessagesForChat: h.savedMessages },
	chatSyncService: new EventTarget(),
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
vi.mock('./projectList.svelte', () => ({ projectOfChat: () => undefined, loadProjects: async () => undefined }));
vi.mock('./projectListLinks', () => ({ hashId: async (id: string) => id }));
vi.mock('./cardName', () => ({ hasStandIn: () => false, withHiddenWords: (words: string) => words }));
vi.mock('./cardMetaState', () => ({ readCardDetails: h.details }));
vi.mock('./nameFault', () => ({ noteLooks: () => undefined, reportNameless: h.faults }));
vi.mock('./firstMessage', () => ({ firstMessage: async () => '' }));

vi.mock('./refusal', () => ({ readRefusal: h.details }));
vi.mock('@openmates/ui/src/services/incognitoChatService', () => ({
	incognitoChatService: { getAllChats: async () => h.secret.chats, getMessagesForChat: async () => h.secret.messages }
}));

import { activeTeamId } from '@openmates/ui/src/stores/teamStore';
import { startTimeline, timeline } from './cards.svelte';

const team = activeTeamId as unknown as ReturnType<typeof writable<string | null>>;
const secret = (more: object = {}) => ({ chat_id: 'secret', is_incognito: true, created_at: 1_790_000_000, updated_at: 1_790_000_000, ...more });
const settle = () => new Promise((done) => setTimeout(done, 200));

let stop: () => void = () => undefined;
afterEach(() => {
	stop();
	team.set(null);
	h.secret.chats = [];
	h.secret.messages = [];
	vi.clearAllMocks();
});

it('shows an Incognito chat with its first words, marked, and asks no saved place about it', async () => {
	h.secret.chats = [secret()];
	h.secret.messages = [{ role: 'user', content: 'A quiet question' }];
	stop = startTimeline();
	await settle();
	expect(timeline.all).toMatchObject([{ id: 'secret', title: 'A quiet question', incognito: true }]);
	for (const ask of [h.savedMessages, h.names, h.details]) expect(ask).not.toHaveBeenCalled();
	expect(h.faults.mock.calls.flatMap(([rows]) => rows), 'not counted as a chat without a name').toEqual([]);
});

it('takes the name that came with the answer', async () => {
	h.secret.chats = [secret({ title: 'Quiet', icon: 'moon', category: 'general_knowledge' })];
	stop = startTimeline();
	await settle();
	expect(timeline.all).toMatchObject([{ title: 'Quiet', incognito: true }]);
});

it('is gone as soon as the chats are thrown away', async () => {
	h.secret.chats = [secret({ title: 'Quiet' })];
	stop = startTimeline();
	await settle();
	expect(timeline.all).toHaveLength(1);
	h.secret.chats = [];
	window.dispatchEvent(new Event('incognitoChatsDeleted'));
	await settle();
	expect(timeline.all).toEqual([]);
});

it('never stands in a team', async () => {
	h.secret.chats = [secret({ title: 'Quiet' })];
	team.set('team-1');
	expect(get(team)).toBe('team-1');
	stop = startTimeline();
	await settle();
	expect(timeline.all).toEqual([]);
});
