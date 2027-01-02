// contract-test-file: tooling
/** Which older chats may be sent for a title and a picture: every kind that stays out, and what of the others is sent. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chat, Message } from '@repo/ui';

const h = vi.hoisted(() => ({
	key: { chatKey: new Uint8Array(1) as Uint8Array | null, isHidden: false, isHiddenCandidate: false },
	here: vi.fn(),
	newest: vi.fn(),
	before: vi.fn()
}));
vi.mock('@repo/ui', () => ({ chatDB: { getMessagesForChat: h.here } }));
vi.mock('@repo/ui/demo_chats', () => ({ isLegalChat: (id: string) => id === 'legal', isPublicChat: (id: string) => id === 'example' }));
vi.mock('@openmates/ui/src/config/api', () => ({ getApiEndpoint: (path: string) => `https://api.example.org${path}` }));
vi.mock('@openmates/ui/src/services/authenticatedChatMessageWindow', () => ({ fetchAuthenticatedChatMessageWindow: h.before }));
vi.mock('@openmates/ui/src/services/hiddenChatService', () => ({ hiddenChatService: { tryDecryptChatKey: async () => h.key } }));
vi.mock('../card/result', () => ({ wordsOf: (text: string) => text.replace(/!\[\]\(embed:[^)]+\)/g, '').trim() }));
vi.mock('../conversation/api.svelte', () => ({ conversationChatId: () => 'conversation' }));
vi.mock('./askCard', () => ({ MAX_MESSAGES: 12 }));
vi.mock('./chatContent', () => ({
	newestMessages: h.newest,
	queued: (job: () => unknown) => job(),
	startOf: (page: { startCursor: number | null; startCursorMessageId: string | null }) =>
		page.startCursor === null ? null : { createdAt: page.startCursor, id: page.startCursorMessageId }
}));
vi.mock('./pictureStore', () => ({
	mayKeep: (chat: Chat) => !chat.team_id && !chat.is_hidden && !chat.is_hidden_candidate && !chat.is_incognito && !chat.is_shared_by_others
}));

import { choose, isOrdinary, surelyNotShared, textsOf } from './olderChoice';

const signal = new AbortController().signal;
const chat = (over: Partial<Chat> = {}): Chat => ({ chat_id: 'own', encrypted_chat_key: 'k', is_shared: false, messages_v: 2, ...over }) as Chat;
let count = 0;
const message = (role: Message['role'], content: string, over: Partial<Message> = {}): Message =>
	({ message_id: `m${++count}`, chat_id: 'own', role, content, created_at: count, status: 'synced', ...over }) as Message;
const said = (): Message[] => [message('user', 'Which bridge is this?'), message('assistant', 'An old one.')];

beforeEach(() => {
	vi.resetAllMocks();
	h.key = { chatKey: new Uint8Array(1), isHidden: false, isHiddenCandidate: false };
});

describe('which chats may be sent', () => {
	it('takes an ordinary chat of the person', async () => {
		expect(await isOrdinary(chat())).toBe(true);
	});

	it.each<[string, Partial<Chat>]>([
		['hidden', { is_hidden: true }],
		['locked', { is_hidden_candidate: true }],
		['temporary', { is_incognito: true }],
		['of a team', { team_id: 'team' }],
		['between two people of a team', { chat_visibility: 'direct' }],
		['with other people in it', { participant_user_hashes: ['a', 'b'] }],
		['shared', { is_shared: true }],
		['shared by a link', { encrypted_shared_short_url: 'x' }],
		['shared by somebody else', { is_shared_by_others: true }],
		['from before signing up', { is_anonymous: true }],
		['started by another chat', { creator_chat_id: 'other' }],
		['a part of another chat', { parent_id: 'other' }],
		['a helper of another chat', { is_sub_chat: true }],
		['the one conversation', { chat_id: 'conversation' }],
		['an example of the app', { chat_id: 'example' }],
		['a legal text of the app', { chat_id: 'legal' }],
		['without a key', { encrypted_chat_key: null }]
	])('leaves out a chat that is %s', async (_, flags) => {
		expect(await isOrdinary(chat(flags))).toBe(false);
	});

	it('leaves out a chat whose key does not open as usual, and one that is gone', async () => {
		h.key = { chatKey: null, isHidden: false, isHiddenCandidate: true };
		expect(await isOrdinary(chat())).toBe(false);
		h.key = { chatKey: new Uint8Array(1), isHidden: true, isHiddenCandidate: false };
		expect(await isOrdinary(chat())).toBe(false);
		expect(await isOrdinary(null)).toBe(false);
	});
});

describe('whether a chat is shared', () => {
	const answers = (chats: unknown[], ok = true): void => void vi.stubGlobal('fetch', vi.fn(async () => ({ ok, json: async () => ({ chats }) })));
	afterEach(() => vi.unstubAllGlobals());

	it('is asked of the server, for exactly this chat', async () => {
		answers([{ id: 'own', is_shared: false }]);
		expect(await surelyNotShared('own', signal)).toBe(true);
		expect(fetch).toHaveBeenCalledWith('https://api.example.org/v1/chats/metadata/batch', expect.objectContaining({ body: '{"chat_ids":["own"],"include_share_state":true}', credentials: 'include' }));
	});

	it.each<[string, unknown[], boolean]>([
		['says so', [{ id: 'own', is_shared: true }], true],
		['does not say', [{ id: 'own' }], true],
		['has nothing noted', [{ id: 'own', is_shared: null }], true],
		['does not know the chat', [], true],
		['answers for another chat', [{ id: 'other', is_shared: false }], true],
		['refuses', [{ id: 'own', is_shared: false }], false]
	])('counts as yes when the server %s', async (_, chats, ok) => {
		answers(chats, ok);
		expect(await surelyNotShared('own', signal)).toBe(false);
	});
});

describe('what of a chat is sent', () => {
	it('is what the person and the assistant said, without references, the newest twelve', () => {
		const many = Array.from({ length: 10 }, said).flat();
		const choice = choose([message('system', '{"type":"app_settings_memories_response"}'), ...many, message('user', '![](embed:1)'), message('assistant', 'Last ![](embed:2)')]);
		if (typeof choice === 'string') throw new Error(choice);
		expect(choice.texts).toHaveLength(12);
		expect(choice.texts.at(-1)).toEqual({ role: 'assistant', content: 'Last' });
	});

	it.each<[string, Message]>([
		['a call', message('system', '{"schema_version":1,"type":"voice_call","action":"started"}')],
		['a call whose note cannot be read', message('system', '[Decrypting...]', { message_id: '00000000-voice-call-abc-started' })],
		['chats that talked to each other', message('system', '{"type":"chat_orchestration"}')],
		['the conversation that sorts sentences', message('system', '{"type":"orchestrator_answer_cards"}')],
		['a message another chat sent', message('user', 'Do this', { sender_name: 'chat:1' })]
	])('is nothing, ever, after %s', (_, note) => {
		expect(choose([note, ...said()])).toBe('never');
	});

	it('is nothing yet while a message cannot be read, is being written or has no answer', () => {
		expect(choose([message('user', '[Content decryption failed]'), ...said()])).toBe('later');
		expect(choose([...said(), message('assistant', 'And', { status: 'streaming' })])).toBe('later');
		expect(choose([...said(), message('user', 'And this one?')])).toBe('later');
		expect(choose([])).toBe('later');
	});

	it('reads a chat from this device when all of it is here', async () => {
		h.here.mockResolvedValue(said());
		expect(await textsOf(chat(), signal)).toMatchObject({ texts: [{ role: 'user' }, { role: 'assistant' }] });
		expect(h.newest).not.toHaveBeenCalled();
	});

	it('finds a call at the very beginning of a long chat', async () => {
		h.here.mockResolvedValue([]);
		h.newest.mockResolvedValue({ messages: said(), hasOlder: false, from: { createdAt: 5, id: 'p' } });
		h.before.mockResolvedValue({ messages: [message('system', '{"type":"voice_call"}')], hasMoreBefore: false, startCursor: 1, startCursorMessageId: 'q' });
		expect(await textsOf(chat({ messages_v: 3 }), signal)).toBe('never');
	});

	it('leaves out a chat whose beginning is too far away to be sure', async () => {
		h.here.mockResolvedValue([]);
		h.newest.mockResolvedValue({ messages: said(), hasOlder: true, from: { createdAt: 900, id: 'p' } });
		let at = 900;
		h.before.mockImplementation(async () => ({ messages: said(), hasMoreBefore: true, startCursor: --at, startCursorMessageId: `p${at}` }));
		expect(await textsOf(chat({ messages_v: 9000 }), signal)).toBe('never');
		expect(h.before).toHaveBeenCalledTimes(4);
	});
});
