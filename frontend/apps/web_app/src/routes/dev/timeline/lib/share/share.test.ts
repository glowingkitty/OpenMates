// contract-test-file: tooling
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { chat, stopChatSharing, metadataOk } = vi.hoisted(() => ({
	chat: { chat_id: 'chat-1', user_id: 'me' } as Record<string, unknown>,
	stopChatSharing: vi.fn(async () => {}),
	metadataOk: { value: true }
}));
vi.mock('@repo/ui', () => ({
	authStore: { subscribe: (run: (v: unknown) => void) => (run({ isAuthenticated: true }), () => {}) },
	chatDB: { getChat: vi.fn(async () => chat), updateChat: vi.fn(async () => {}) }
}));
vi.mock('@openmates/ui/src/config/api', () => ({ getApiEndpoint: (path: string) => path }));
vi.mock('@openmates/ui/src/demo_chats/convertToChat', () => ({ isPublicChat: () => false }));
vi.mock('@openmates/ui/src/services/cryptoService', () => ({ uint8ArrayToBase64: () => 'raw-key' }));
vi.mock('@openmates/ui/src/services/chatSharing', () => ({ canShareChat: () => true }));
vi.mock('@openmates/ui/src/services/embedShareEncryption', () => ({ generateEmbedShareKeyBlob: vi.fn(async () => 'embed-blob') }));
vi.mock('@openmates/ui/src/services/encryption/ChatKeyManager', () => ({ chatKeyManager: { getKeySync: () => new Uint8Array(32), getKey: vi.fn() } }));
vi.mock('@openmates/ui/src/services/encryption/MessageEncryptor', () => ({ encryptWithChatKey: vi.fn(async () => 'sealed-link'), decryptWithChatKey: vi.fn() }));
vi.mock('@openmates/ui/src/services/shareEncryption', () => ({ generateShareKeyBlob: vi.fn(async () => 'chat-blob') }));
vi.mock('@openmates/ui/src/services/sharedChatKeyStorage', () => ({ getSharedChatUrl: vi.fn() }));
vi.mock('@openmates/ui/src/services/shortUrlEncryption', () => ({
	generateShortUrlParts: () => ({ shortKey: 'k3y', token: ['Abc', '12345'].join('') }),
	encryptShareUrl: vi.fn(async () => 'sealed-url'),
	buildShortUrlDecided: vi.fn(async () => 'https://example.org/s/Abc12345#k3y')
}));
vi.mock('@openmates/ui/src/services/stopChatSharing', () => ({ stopChatSharing }));
vi.mock('@openmates/ui/src/services/embedResolver', () => ({ resolveEmbed: vi.fn(async () => null) }));
vi.mock('../card/result', () => ({
	embedIdsOf: () => ['search', 'mail'],
	openEmbed: async (id: string) => ({ embedId: id, content: id === 'search' ? { embed_ids: 'flight-1|flight-2' } : {} })
}));

import type { Chat } from '@repo/ui';
import { hidePrivate } from './hide';
import { MayBeOpen, NO_TERMS, share, stopSharing, tokenOf } from './links';
import { embedOf } from './target';
import { durationWords, shareWords } from './words';

const target = { kind: 'chat' as const, chat: chat as unknown as Chat };
let calls: { path: string; method: string; body: Record<string, unknown> }[] = [];

beforeEach(() => {
	calls = [];
	metadataOk.value = true;
	stopChatSharing.mockReset().mockResolvedValue(undefined);
	vi.stubGlobal('location', { origin: 'https://example.org' });
	vi.stubGlobal('window', { dispatchEvent: vi.fn() });
	vi.stubGlobal('CustomEvent', class {});
	vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
		calls.push({ path, method: init.method ?? '', body: init.body ? JSON.parse(String(init.body)) : {} });
		const ok = metadataOk.value || !path.endsWith('/metadata');
		return { ok, status: ok ? 200 : 500, json: async () => ({ success: true }) };
	}));
});

describe('the link of a shared chat', () => {
	it('stores nothing readable of the chat and never the key', async () => {
		expect(await share(target, NO_TERMS)).toBe('https://example.org/s/Abc12345#k3y');
		const metadata = calls.find((c) => c.path.endsWith('/chat/metadata'));
		expect(metadata?.body).toMatchObject({ title: 'A chat for you', summary: 'Shared with OpenMates', share_cta_text: 'A chat for you', icon: '', follow_up_suggestions: [], image_bubbles: [], share_pii: false, encrypted_shared_short_url: 'sealed-link' });
		for (const { body } of calls) expect(JSON.stringify(body)).not.toMatch(/raw-key|chat-blob|k3y/);
	});
	it('is closed again when the server does not confirm it', async () => {
		metadataOk.value = false;
		await expect(share(target, NO_TERMS)).rejects.toThrow('status 500');
		expect(stopChatSharing).toHaveBeenCalledWith('chat-1');
		stopChatSharing.mockRejectedValue(new Error('offline'));
		await expect(share(target, NO_TERMS)).rejects.toBeInstanceOf(MayBeOpen);
	});
	it('takes the place of an earlier one only after that is closed', async () => {
		stopChatSharing.mockRejectedValue(new Error('offline'));
		await expect(share(target, { ...NO_TERMS, password: 'garden' }, 'https://example.org/s/Old12345#k')).rejects.toThrow('offline');
		expect(calls).toEqual([]);
	});
	it('stopping is passed on when it is not confirmed', async () => {
		stopChatSharing.mockRejectedValue(new Error('not confirmed'));
		await expect(stopSharing(target)).rejects.toThrow('not confirmed');
	});
});

it('reads the public part of a short link only', () => {
	expect(tokenOf('https://example.org/s/Abc12345#k3y')).toBe('Abc12345');
	expect(tokenOf('https://example.org/s/#Abc12345-k3y')).toBe('Abc12345');
	expect(tokenOf('https://example.org/share/chat/1#key=x')).toBeUndefined();
});

it('shows private details as dots, also where a word is hidden in parts', () => {
	expect(hidePrivate('Hi [PERSON_NAME_1_77ca0b1d], [EMAIL_1_org] [1] [Note]')).toBe('Hi •••, ••• [1] [Note]');
});

it('the link opens the search a picture was made from, and there is none for words alone', async () => {
	const answer = { id: 'a', role: 'assistant' as const, content: '', createdAt: 0, streaming: false, thinking: false };
	const made = (from?: string) => ({ picture: { kind: 'text' as const }, from, missing: false, release: () => {} });
	expect(await embedOf(made('mail'), undefined, answer, 'chat-1')).toBe('mail');
	expect(await embedOf(made('flight-2'), undefined, answer, 'chat-1')).toBe('search');
	expect(await embedOf(made(), undefined, answer, 'chat-1')).toBeUndefined();
	expect(await embedOf(made('mail'), 'mail', answer, 'chat-1')).toBeUndefined();
	expect(await embedOf({ ...made('mail'), leaves: 'mail' }, 'mail', answer, 'chat-1')).toBe('mail');
});

it('speaks German only where German is set', () => {
	expect(shareWords('de-DE').share).toBe('Teilen');
	expect(shareWords('fr').share).toBe('Share');
	expect(durationWords(0, 'de')).toBe('Unbegrenzt');
	expect(durationWords(604800, null)).toBe('7 days');
});
