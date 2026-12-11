// contract-test-file: tooling
// Direct Team chat page glue: HTTP order, scope fences and core hand-offs; the crypto itself is pinned in the Rust core tests.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const testState = vi.hoisted(() => {
  function store<T>(initial: T) {
    let value = initial;
    const listeners = new Set<(next: T) => void>();
    return {
      set(next: T) { value = next; listeners.forEach(listener => listener(value)); },
      subscribe(listener: (next: T) => void) { listeners.add(listener); listener(value); return () => listeners.delete(listener); },
    };
  }
  return {
  auth: store({ isAuthenticated: true }),
  profile: store({ user_id: 'alice' }),
  epoch: 1,
  probe: new Uint8Array(32) as Uint8Array<ArrayBufferLike>,
  clear: null as null | (() => void),
  clearers: new Set<() => void>(),
  rust: vi.fn(),
  getAllChats: vi.fn(),
  addChat: vi.fn(),
  upsertChat: vi.fn(),
  injectKey: vi.fn(),
  keyCache: null as null | { accountId: string; apiEndpoint: string; key: Record<string, unknown> },
  cacheRead: vi.fn(),
  cacheWrite: vi.fn(),
  apiOrigin: '',
  context: { teamId: 'team-1', epoch: 1, team: { status: 'active' } },
}; });

vi.mock('../../config/api', () => ({ getApiEndpoint: (path: string) => `${testState.apiOrigin}${path}` }));
vi.mock('../userDB', () => ({ userDB: {
  getAccountChatKeyCache: (...args: unknown[]) => testState.cacheRead(...args),
  setAccountChatKeyCache: (...args: unknown[]) => testState.cacheWrite(...args),
} }));
vi.mock('../../stores/userProfile', () => ({ userProfile: testState.profile }));
vi.mock('../../stores/authStore', () => ({ authStore: testState.auth }));
vi.mock('../../stores/teamStore', () => ({
  getActiveTeamContextSnapshot: () => testState.context,
  isActiveTeamContext: (id: string, epoch: number) => id === testState.context.teamId && epoch === testState.context.epoch,
}));
vi.mock('../workspaceCacheLifecycle', () => ({
  getWorkspaceCacheEpoch: () => testState.epoch,
  registerWorkspaceCacheClear: (clear: () => void) => {
    testState.clearers.add(clear);
    testState.clear = () => { for (const clearCache of testState.clearers) clearCache(); };
  },
}));
vi.mock('../cryptoService', () => ({ getKeyFromStorage: async () => ({}) }));
vi.mock('../rustCore/authOperation', () => ({ callRustDirectChat: (...args: unknown[]) => testState.rust(...args) }));
vi.mock('../encryption/ChatKeyManager', () => ({ chatKeyManager: {
  injectKey: (...args: unknown[]) => testState.injectKey(...args), removeKey: vi.fn(),
} }));
vi.mock('../db', () => ({ chatDB: {
  getAllChats: (...args: unknown[]) => testState.getAllChats(...args),
  addChat: (...args: unknown[]) => testState.addChat(...args),
} }));
vi.mock('../chatListCache', () => ({ chatListCache: { upsertChat: (...args: unknown[]) => testState.upsertChat(...args) } }));
vi.mock('../drafts/draftConstants', () => ({ LOCAL_CHAT_LIST_CHANGED_EVENT: 'local-chat-list-changed' }));
import { createDirectChat, ensureDirectChatIdentity, unwrapDirectTeamChatKey, upgradeDirectChatEnvelopes, DirectChatError } from '../directChatService';

const savedKey = { version: 1, key_id: 'key-id', public_key: 'public', encrypted_private_key: 'ZW5jcnlwdGVk', pq_key_id: 'pq-id' };
const v1Key = { version: 1, key_id: 'key-id', public_key: 'public', encrypted_private_key: 'ZW5jcnlwdGVk' };
const info = { keyId: 'key-id', publicKey: 'public', pqKeyId: 'pq-id', ownHash: 'hash-alice' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const methods = (fetchMock: ReturnType<typeof vi.fn>) => fetchMock.mock.calls.map(call => call[1]?.method ?? 'GET');
/** The core double: identity info, enrolment bodies from `enrolment`, a fixed chat key. */
function core(enrolment: { identity: unknown; pq: unknown } = { identity: null, pq: null }) {
  testState.rust.mockImplementation(async (call: { action: string; chatId?: string }) => {
    switch (call.action) {
      case 'enrolment': return JSON.stringify(enrolment);
      case 'unlock': return info;
      case 'envelope': return new Uint8Array(32).fill(7);
      case 'seal': return { chatId: 'chat-1', chatKey: new Uint8Array(32).fill(9), body: JSON.stringify({
        chat_id: 'chat-1', recipient_user_hash: 'hash-bob', encrypted_title: 'encrypted-title',
        participant_key_envelopes: { 'hash-alice': { key_id: 'key-id', encrypted_chat_key: 'OMDM1.a', encrypted_chat_key_v2: 'OMDM2.a' },
          'hash-bob': { key_id: 'bob-key', encrypted_chat_key: 'OMDM1.b' } } }) };
      default: return true;
    }
  });
}

describe('direct Team chat identity and recipient setup', () => {
  beforeEach(() => {
    testState.epoch += 1;
    testState.context.epoch += 1;
    testState.clear?.();
    testState.auth.set({ isAuthenticated: true });
    testState.profile.set({ user_id: 'alice' });
    testState.rust.mockReset();
    core();
    testState.getAllChats.mockReset().mockResolvedValue([]);
    testState.addChat.mockReset().mockResolvedValue(undefined);
    testState.upsertChat.mockReset();
    testState.injectKey.mockReset().mockReturnValue(true);
    testState.context.teamId = 'team-1';
    testState.keyCache = null;
    testState.apiOrigin = '';
    testState.cacheRead.mockReset().mockImplementation(async (guard: () => void) => { guard(); return testState.keyCache; });
    testState.cacheWrite.mockReset().mockImplementation(async (record: typeof testState.keyCache, guard: () => void) => { guard(); testState.keyCache = record; });
  });

  it('uses the enrolled account record, coalesces concurrent unlocks and announces v2 reading', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ key: savedKey }));
    vi.stubGlobal('fetch', fetchMock);
    const [first, second] = await Promise.all([ensureDirectChatIdentity(), ensureDirectChatIdentity()]);
    expect(first).toEqual(second);
    expect(first).toMatchObject(info);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].headers['X-OpenMates-Client-Capabilities']).toBe('pq-envelopes-v2');
    expect(testState.rust.mock.calls.filter(([call]) => call.action === 'unlock')).toHaveLength(1);
  });

  it('publishes the identity and the X-Wing key the core asks for, in that order, then re-reads', async () => {
    core({ identity: { key_id: 'key-id' }, pq: { pq_key_id: 'pq-id' } });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ key: null }))
      .mockResolvedValueOnce(json({ key: v1Key }))
      .mockResolvedValueOnce(json({ key: savedKey }))
      .mockResolvedValueOnce(json({ key: savedKey }));
    vi.stubGlobal('fetch', fetchMock);
    await ensureDirectChatIdentity();
    expect(methods(fetchMock)).toEqual(['GET', 'PUT', 'PUT', 'GET']);
    expect(fetchMock.mock.calls[2][0]).toBe('/v1/account/chat-encryption-key/pq');
    expect(testState.keyCache?.key).toEqual(savedKey);
  });

  it('keeps OMDM1 when the server rejects the X-Wing enrolment (409 or an older server 404)', async () => {
    core({ identity: null, pq: { pq_key_id: 'pq-id' } });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ key: v1Key })).mockResolvedValueOnce(json({ detail: 'nope' }, 404)).mockResolvedValueOnce(json({ key: v1Key }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(ensureDirectChatIdentity()).resolves.toMatchObject({ keyId: 'key-id' });
  });

  it('does not register an identity if the account changes while the core prepares it', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ key: null }));
    vi.stubGlobal('fetch', fetchMock);
    testState.rust.mockImplementationOnce(async () => {
      testState.profile.set({ user_id: 'bob' });
      testState.epoch += 1;
      return JSON.stringify({ identity: { key_id: 'key-id' }, pq: null });
    });
    await expect(ensureDirectChatIdentity()).rejects.toMatchObject({ code: 'cancelled' });
    expect(methods(fetchMock)).toEqual(['GET']);
  });

  it('uses the winning identity after a concurrent device enrollment', async () => {
    core({ identity: { key_id: 'key-id' }, pq: null });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ key: null })).mockResolvedValueOnce(json({ detail: 'already enrolled' }, 409))
      .mockResolvedValueOnce(json({ key: savedKey }));
    vi.stubGlobal('fetch', fetchMock);
    testState.rust.mockImplementationOnce(async () => JSON.stringify({ identity: { key_id: 'key-id' }, pq: null }))
      .mockImplementationOnce(async () => JSON.stringify({ identity: null, pq: null }));
    await expect(ensureDirectChatIdentity()).resolves.toMatchObject({ keyId: 'key-id' });
    expect(methods(fetchMock)).toEqual(['GET', 'PUT', 'GET']);
  });

  it('unlocks an enrolled cached record offline after a cold module reset', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ key: savedKey })));
    await ensureDirectChatIdentity();
    expect(testState.keyCache).toEqual({ accountId: 'alice', apiEndpoint: '/v1/account/chat-encryption-key', key: savedKey });
    testState.epoch += 1;
    testState.clear?.();
    vi.resetModules();
    const { ensureDirectChatIdentity: coldEnsure } = await import('../directChatService');
    const fetchMock = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetchMock);
    await expect(coldEnsure()).resolves.toMatchObject({ keyId: 'key-id', publicKey: 'public' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to a cached OMDM1-only record when the server is unreachable', async () => {
    testState.keyCache = { accountId: 'alice', apiEndpoint: '/v1/account/chat-encryption-key', key: v1Key };
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await expect(ensureDirectChatIdentity()).resolves.toMatchObject({ keyId: 'key-id' });
  });

  it('maps a core refusal to an invalid-identity error', async () => {
    testState.keyCache = { accountId: 'alice', apiEndpoint: '/v1/account/chat-encryption-key', key: savedKey };
    testState.rust.mockRejectedValueOnce({ code: 'direct_chat' });
    vi.stubGlobal('fetch', vi.fn());
    await expect(ensureDirectChatIdentity()).rejects.toMatchObject({ code: 'invalid' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { accountId: 'bob', apiEndpoint: '/v1/account/chat-encryption-key' },
    { accountId: 'alice', apiEndpoint: 'https://other.example/v1/account/chat-encryption-key' },
  ])('ignores a record bound to a different account or API origin: %j', async binding => {
    testState.keyCache = { ...binding, key: savedKey };
    const fetchMock = vi.fn().mockResolvedValue(json({ key: savedKey }));
    vi.stubGlobal('fetch', fetchMock);
    await ensureDirectChatIdentity();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(testState.keyCache).toEqual({ accountId: 'alice', apiEndpoint: '/v1/account/chat-encryption-key', key: savedKey });
  });

  it('keeps online enrollment usable when encrypted cache storage is full', async () => {
    testState.cacheWrite.mockRejectedValueOnce(new DOMException('Quota exceeded', 'QuotaExceededError'));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ key: savedKey })));
    await expect(ensureDirectChatIdentity()).resolves.toMatchObject({ keyId: 'key-id' });
  });

  it('does not retain identity when logout advances the epoch during cache write', async () => {
    testState.cacheWrite.mockImplementationOnce(async (_record: unknown, guard: () => void) => {
      testState.auth.set({ isAuthenticated: false });
      testState.epoch += 1;
      testState.clear?.();
      guard();
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ key: savedKey })));
    await expect(ensureDirectChatIdentity()).rejects.toMatchObject({ code: 'cancelled' });
    expect(testState.keyCache).toBeNull();
  });

  it('opens an OMDM2 envelope through the core and rejects other prefixes', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ key: savedKey })));
    const key = await unwrapDirectTeamChatKey('team-1', 'chat-1', 'OMDM2.envelope');
    expect(key).toEqual(new Uint8Array(32).fill(7));
    expect(testState.rust).toHaveBeenCalledWith(expect.objectContaining({ action: 'envelope', envelope: 'OMDM2.envelope', teamId: 'team-1', chatId: 'chat-1' }));
    await expect(unwrapDirectTeamChatKey('team-1', 'chat-1', 'OMTK2.x')).rejects.toMatchObject({ code: 'invalid' });
  });

  it('stops before creation when the recipient has not enrolled', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ key: savedKey }))
      .mockResolvedValueOnce(json({ detail: 'CHAT_ENCRYPTION_KEY_PENDING' }, 404));
    vi.stubGlobal('fetch', fetchMock);
    await expect(createDirectChat('team-1', 'hash-bob')).rejects.toMatchObject({ code: 'pending' } satisfies Partial<DirectChatError>);
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
      '/v1/account/chat-encryption-key',
      '/v1/teams/team-1/members/hash-bob/chat-encryption-key',
    ]);
  });

  function createFetch(chatOverrides: Record<string, unknown> = {}) {
    return vi.fn()
      .mockResolvedValueOnce(json({ key: savedKey }))
      .mockResolvedValueOnce(json({ key_id: 'bob-key', public_key: 'bob-public' }))
      .mockImplementationOnce(async (_path: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string);
        return json({ chat: {
          chat_id: body.chat_id, team_id: 'team-1', chat_visibility: 'direct',
          participant_user_hashes: ['hash-alice', 'hash-bob'], encrypted_chat_key: 'OMDM1.a',
          encrypted_title: body.encrypted_title, messages_v: 0, title_v: 0, ...chatOverrides,
        } });
      });
  }

  it('posts the core-sealed body, verifies the response in the core and stores the projection', async () => {
    const fetchMock = createFetch();
    vi.stubGlobal('fetch', fetchMock);
    const chat = await createDirectChat('team-1', 'hash-bob');
    expect(chat.chat_id).toBe('chat-1');
    const submitted = JSON.parse(fetchMock.mock.calls[2][1].body);
    expect(submitted.participant_key_envelopes['hash-alice'].encrypted_chat_key_v2).toMatch(/^OMDM2\./);
    expect(submitted.encrypted_title).toBe('encrypted-title');
    expect(testState.rust).toHaveBeenCalledWith(expect.objectContaining({ action: 'verify_created', chatId: 'chat-1', chatKey: new Uint8Array(32).fill(9) }));
    expect(testState.injectKey).toHaveBeenCalledWith('chat-1', new Uint8Array(32).fill(9), 'created');
    expect(testState.addChat).toHaveBeenCalledWith(expect.objectContaining({ chat_id: 'chat-1' }), undefined, {
      isFromSync: true, writeGuard: expect.any(Function),
    });
    expect(testState.upsertChat).toHaveBeenCalledWith(chat);
  });

  it('stores nothing when the core refuses the server response', async () => {
    vi.stubGlobal('fetch', createFetch());
    testState.rust.mockImplementation(async (call: { action: string }) => {
      if (call.action === 'verify_created') throw { code: 'direct_chat' };
      if (call.action === 'seal') return { chatId: 'chat-1', chatKey: new Uint8Array(32), body: JSON.stringify({ chat_id: 'chat-1' }) };
      return call.action === 'unlock' ? info : true;
    });
    await expect(createDirectChat('team-1', 'hash-bob')).rejects.toMatchObject({ code: 'invalid' });
    expect(testState.injectKey).not.toHaveBeenCalled();
    expect(testState.addChat).not.toHaveBeenCalled();
  });

  it('does not publish a chat after its Team changes while IndexedDB saves it', async () => {
    vi.stubGlobal('fetch', createFetch());
    let commitGuard: (() => void) | undefined;
    testState.addChat.mockImplementationOnce(async (_chat: unknown, _transaction: unknown, options: { writeGuard: () => void }) => {
      commitGuard = options.writeGuard;
      options.writeGuard();
      testState.context.epoch += 1;
    });
    await expect(createDirectChat('team-1', 'hash-bob')).rejects.toMatchObject({ code: 'cancelled' });
    expect(commitGuard).toBeTypeOf('function');
    expect(() => commitGuard!()).toThrow(/Team changed/);
    expect(testState.upsertChat).not.toHaveBeenCalled();
  });

  describe('background OMDM1 to OMDM2 upgrade', () => {
    beforeEach(() => { testState.keyCache = { accountId: 'alice', apiEndpoint: '/v1/account/chat-encryption-key', key: savedKey }; });
    const directRow = (index: number) => ({ chat_id: `c${index}`, team_id: 'team-1', chat_visibility: 'direct',
      participant_user_hashes: ['hash-alice', 'hash-bob'], encrypted_chat_key: 'OMDM1.x' });

    it('seals, verifies, then confirms; at most 8 chats per pass; one pass per chat', async () => {
      testState.getAllChats.mockResolvedValue(Array.from({ length: 10 }, (_, i) => directRow(i)));
      testState.rust.mockImplementation(async (call: { action: string }) => {
        if (call.action === 'unlock') return info;
        if (call.action === 'plan_upgrade') return { step: 'seal', chat_id: 'c', own_hash: 'hash-alice', body: { encrypted_chat_key_v2: 'OMDM2.x' } };
        return true;
      });
      const fetchMock = vi.fn().mockImplementation(async () => json({ chat: { id: 'c' } }));
      vi.stubGlobal('fetch', fetchMock);
      await upgradeDirectChatEnvelopes();
      const urls = fetchMock.mock.calls.map(call => call[0] as string);
      expect(urls.filter(url => url.endsWith('/v2'))).toHaveLength(8);
      expect(urls.filter(url => url.endsWith('/confirm-v2'))).toHaveLength(8);
      const actions = testState.rust.mock.calls.map(([call]) => call.action);
      expect(actions.indexOf('verify_upgrade')).toBeGreaterThan(-1);
      await upgradeDirectChatEnvelopes();
      expect(fetchMock.mock.calls.map(call => call[0] as string).filter(url => url.endsWith('/confirm-v2'))).toHaveLength(10);
    });

    it('never confirms when the core rejects the verification', async () => {
      testState.getAllChats.mockResolvedValue([directRow(1)]);
      testState.rust.mockImplementation(async (call: { action: string }) => {
        if (call.action === 'unlock') return info;
        if (call.action === 'plan_upgrade') return { step: 'confirm', chat_id: 'c1' };
        throw { code: 'direct_chat' };
      });
      const fetchMock = vi.fn().mockResolvedValue(json({}));
      vi.stubGlobal('fetch', fetchMock);
      await upgradeDirectChatEnvelopes();
      expect(fetchMock.mock.calls.map(call => call[0] as string).some(url => url.endsWith('/confirm-v2'))).toBe(false);
    });

    it('skips accounts without an X-Wing key', async () => {
      testState.getAllChats.mockResolvedValue([directRow(1)]);
      testState.rust.mockImplementation(async (call: { action: string }) => (call.action === 'unlock' ? { ...info, pqKeyId: null } : true));
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ key: v1Key })));
      await upgradeDirectChatEnvelopes();
      expect(testState.rust.mock.calls.some(([call]) => call.action === 'plan_upgrade')).toBe(false);
    });
  });
});
