import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get, type Writable } from 'svelte/store';

const mocks = vi.hoisted(() => ({
  owner: 'account-a' as string | null,
  auth: null as unknown as Writable<{ isInitialized: boolean; isAuthenticated: boolean }>,
  profile: null as unknown as Writable<{ user_id: string | null }>,
  read: vi.fn(), decrypt: vi.fn(async (value: string) => value),
  encrypt: vi.fn(async (value: string) => value), save: vi.fn(),
  storageGet: vi.fn(), storageSet: vi.fn(), storageRemove: vi.fn(),
  sync: vi.fn(async () => true), invalidators: [] as Array<() => void>,
}));
vi.mock('../../services/workspaceQueryCache', () => ({ getWorkspaceCacheIdentity: () => mocks.owner }));
vi.mock('../../services/workspaceCacheLifecycle', () => ({ registerWorkspaceCacheClear: (fn: () => void) => mocks.invalidators.push(fn) }));
vi.mock('../authState', async () => {
  const { writable } = await import('svelte/store');
  mocks.auth = writable({ isInitialized: true, isAuthenticated: mocks.owner !== null });
  return { authStore: mocks.auth };
});
vi.mock('../userProfile', async () => {
  const { writable } = await import('svelte/store');
  mocks.profile = writable({ user_id: mocks.owner });
  return { userProfile: mocks.profile };
});
vi.mock('../../services/db', () => ({ chatDB: {
  getAppSettingsMemoriesEntriesByApp: mocks.read, storeAppSettingsMemoriesEntries: mocks.save,
} }));
vi.mock('../../services/cryptoService', () => ({
  decryptWithMasterKey: mocks.decrypt, encryptWithMasterKey: mocks.encrypt,
  getKeyFromStorage: vi.fn(async () => ({})),
}));
// The hydration defaults are planned by the Rust settings unit (no Worker in unit tests); this double applies the same defaults.
vi.mock('../../services/appSettingsRequestDecisions', () => ({
  decidePrivacyEntry: vi.fn(async (itemType: string, data: Record<string, unknown>, defaultCategories: Record<string, boolean>) => {
    if (itemType === 'pii_detection_settings') {
      return { kind: 'pii', masterEnabled: data.masterEnabled ?? true, enhancedEnabled: data.enhancedEnabled ?? true,
        categories: { ...defaultCategories, ...((data.categories as Record<string, unknown> | undefined) || {}) } };
    }
    if (itemType === 'location_settings') return { kind: 'location', impreciseByDefault: data.impreciseByDefault ?? true };
    if (itemType === 'personal_data_entry') {
      return { kind: 'personal', type: data.type || 'custom', title: data.title || '', textToHide: data.textToHide || '',
        replaceWith: data.replaceWith || '', enabled: data.enabled ?? true, addressLines: data.addressLines };
    }
    return { kind: 'other' };
  }),
}));
vi.mock('../../services/chatSyncService', () => ({ chatSyncService: { sendStoreAppSettingsMemoriesEntry: mocks.sync } }));
function row(data: Record<string, unknown>) {
  return { id: 'pii-settings', item_type: 'pii_detection_settings', item_key: 'hashed', item_version: 1,
    created_at: 1, encrypted_item_json: JSON.stringify(data) };
}

// The persisted mutation used to exercise owner fences and write ordering is the never-flag list.
const words = (store: { settings: Parameters<typeof get>[0] }) => (get(store.settings) as { neverFlag: Array<{ word: string }> }).neverFlag.map(entry => entry.word);
const hasAcme = (settings: { neverFlag: Array<{ word: string }> }) => settings.neverFlag.some(entry => entry.word === 'Acme');

describe('personal-data preference hydration', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  beforeEach(() => {
    vi.resetModules(); vi.clearAllMocks(); mocks.invalidators.length = 0; mocks.owner = 'account-a';
    mocks.auth?.set({ isInitialized: true, isAuthenticated: true });
    mocks.profile?.set({ user_id: mocks.owner });
    mocks.decrypt.mockImplementation(async value => value);
    mocks.encrypt.mockImplementation(async value => value);
    mocks.save.mockReset().mockResolvedValue(undefined);
    mocks.sync.mockReset().mockResolvedValue(true);
    mocks.read.mockResolvedValue([row({ masterEnabled: true, neverFlag: [{ word: 'Acme', enabled: true }] })]);
    mocks.storageGet.mockReturnValue(null);
    vi.stubGlobal("localStorage", { getItem: mocks.storageGet, setItem: mocks.storageSet, removeItem: mocks.storageRemove });
  });

  // contract-test: direct surface=gui.web assertions=pii.web.enhanced-default-and-opt-out,pii.web.local-bounded-inference
  it('keeps anonymous readiness stable through account sync and drops the stale local opt-out', async () => {
    mocks.owner = null;
    const { personalDataStore } = await import('../personalDataStore');
    await personalDataStore.ensureEnhancementReady();
    const readiness: boolean[] = [];
    const stop = personalDataStore.enhancementReady.subscribe(value => readiness.push(value));
    window.dispatchEvent(new Event('appSettingsMemoriesSyncReady'));
    window.dispatchEvent(new Event('appSettingsMemoriesEntrySynced'));
    await Promise.resolve();
    expect(readiness).toEqual([true]);
    mocks.storageGet.mockReturnValue('false');
    await personalDataStore.loadFromStorage();
    expect(get(personalDataStore.settings).enhancedEnabled).toBe(true);
    expect(mocks.storageRemove).toHaveBeenCalledWith('openmates:anonymous:enhanced-pii');
    expect(get(personalDataStore.enhancementReady)).toBe(true);
    stop();
  });

  // contract-test: direct surface=gui.web assertions=pii.web.enhanced-default-and-opt-out
  it('holds readiness closed until the encrypted opt-out is decrypted and retains baseline settings', async () => {
    let finish!: (value: string) => void;
    mocks.decrypt.mockImplementationOnce(value => new Promise(resolve => { finish = () => resolve(value); }));
    const { personalDataStore } = await import('../personalDataStore');
    const load = personalDataStore.ensureEnhancementReady();
    await vi.waitFor(() => expect(mocks.decrypt).toHaveBeenCalled());
    expect(get(personalDataStore.enhancementReady)).toBe(false);
    finish(''); await load;
    expect(get(personalDataStore.enhancementReady)).toBe(true);
    expect(get(personalDataStore.settings)).toMatchObject({ masterEnabled: true, enhancedEnabled: true, neverFlag: [{ word: 'Acme', enabled: true }],
      categories: { email_addresses: true, api_keys: true } });
  });

  // contract-test: direct surface=gui.web assertions=pii.web.enhanced-default-and-opt-out
  it('defaults legacy encrypted preferences to an empty never-flag list and persists a word in the encrypted singleton', async () => {
    mocks.read.mockResolvedValue([row({ masterEnabled: true, categories: { phone_numbers: false } })]);
    const { personalDataStore } = await import('../personalDataStore');
    await personalDataStore.ensureEnhancementReady();
    expect(words(personalDataStore)).toEqual([]);
    await personalDataStore.addNeverFlagWord('Acme');
    expect(JSON.parse(mocks.encrypt.mock.calls[0][0])).toMatchObject({
      masterEnabled: true, enhancedEnabled: true, neverFlag: [{ word: 'Acme', enabled: true }], categories: { phone_numbers: false },
    });
    expect(await personalDataStore.waitForPrivacyMutations()).toBe(true);
  });

  // contract-test: direct surface=gui.web assertions=pii.web.enhanced-default-and-opt-out
  it('lets a send wait for the reload-time profile and first encrypted sync instead of capturing stale authority', async () => {
    mocks.read.mockResolvedValue([]);
    mocks.owner = null;
    const { personalDataStore } = await import('../personalDataStore');
    let settled = false;
    const waiting = personalDataStore.waitForEnhancementReady().then(() => { settled = true; });
    await Promise.resolve();
    mocks.owner = 'account-a';
    mocks.profile.set({ user_id: 'account-a' });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(settled).toBe(false);
    window.dispatchEvent(new CustomEvent('appSettingsMemoriesSyncReady'));
    await waiting;
    expect(get(personalDataStore.enhancementReady)).toBe(true);
  });

  // contract-test: direct surface=gui.web assertions=pii.web.enhanced-default-and-opt-out,pii.web.local-bounded-inference
  it('does not interpret a cold account cache as permission to initialize before the first encrypted sync', async () => {
    mocks.read.mockResolvedValue([]);
    const { personalDataStore } = await import('../personalDataStore');
    await personalDataStore.ensureEnhancementReady();
    expect(get(personalDataStore.enhancementReady)).toBe(false);
    window.dispatchEvent(new CustomEvent('appSettingsMemoriesSyncReady'));
    await personalDataStore.loadFromStorage();
    expect(get(personalDataStore.enhancementReady)).toBe(true);
    expect(words(personalDataStore)).toEqual([]);
  });

  // contract-test: direct surface=gui.web assertions=pii.web.enhanced-default-and-opt-out
  it('stays ready after entering a Team workspace once the account sync has landed', async () => {
    mocks.read.mockResolvedValue([]);
    mocks.owner = 'https://api.example.org/v1|user-1||0|0';
    const { personalDataStore } = await import('../personalDataStore');
    window.dispatchEvent(new CustomEvent('appSettingsMemoriesSyncReady'));
    await personalDataStore.loadFromStorage();
    expect(get(personalDataStore.enhancementReady)).toBe(true);
    // Opening a Team chat changes the workspace identity (Team id and epoch), not the account.
    mocks.owner = 'https://api.example.org/v1|user-1|team-1|3|0';
    await personalDataStore.waitForEnhancementReady();
    expect(get(personalDataStore.enhancementReady)).toBe(true);
  });

  // contract-test: direct surface=gui.web assertions=pii.web.enhanced-default-and-opt-out
  it('stays ready in a Team workspace after a reload, where Team syncs resend no account settings', async () => {
    mocks.read.mockResolvedValue([]);
    const stored = new Map<string, string>();
    mocks.storageGet.mockImplementation((key: string) => stored.get(key) ?? null);
    mocks.storageSet.mockImplementation((key: string, value: string) => { stored.set(key, value); });
    mocks.owner = 'https://api.example.org/v1|user-2||0|0';
    let store = (await import('../personalDataStore')).personalDataStore;
    window.dispatchEvent(new CustomEvent('appSettingsMemoriesSyncReady'));
    await store.loadFromStorage();
    expect(get(store.enhancementReady)).toBe(true);
    // A reload drops module state; the Team phased sync after it sends no app settings.
    vi.resetModules();
    mocks.owner = 'https://api.example.org/v1|user-2|team-1|1|0';
    store = (await import('../personalDataStore')).personalDataStore;
    await store.waitForEnhancementReady();
    expect(get(store.enhancementReady)).toBe(true);
    // Another account on this browser still waits for its own sync.
    vi.resetModules();
    mocks.owner = 'https://api.example.org/v1|user-3|team-1|1|0';
    store = (await import('../personalDataStore')).personalDataStore;
    await store.ensureEnhancementReady();
    expect(get(store.enhancementReady)).toBe(false);
  });

  // contract-test: direct surface=gui.web assertions=pii.web.enhanced-default-and-opt-out,pii.web.local-bounded-inference
  it('fences the old owner during decryption and never publishes its readiness into another account', async () => {
    let finish!: () => void;
    mocks.decrypt.mockImplementationOnce(value => new Promise(resolve => { finish = () => resolve(value); }));
    const { personalDataStore } = await import('../personalDataStore');
    const load = personalDataStore.ensureEnhancementReady();
    await vi.waitFor(() => expect(mocks.decrypt).toHaveBeenCalled());
    mocks.owner = 'account-b'; mocks.profile.set({ user_id: 'account-b' });
    mocks.read.mockResolvedValue([]);
    finish(); await load;
    await personalDataStore.ensureEnhancementReady();
    expect(get(personalDataStore.enhancementReady)).toBe(false);
    expect(words(personalDataStore)).toEqual([]);
  });

  // contract-test: direct surface=gui.web assertions=pii.web.enhanced-default-and-opt-out,pii.web.local-bounded-inference
  it('restarts an in-flight hydration for a remote opt-out and discards the older enabled result', async () => {
    mocks.read.mockResolvedValue([row({ masterEnabled: true })]);
    let finishOlderRead!: () => void;
    mocks.decrypt.mockImplementationOnce(value => new Promise(resolve => { finishOlderRead = () => resolve(value); }));
    const { personalDataStore } = await import('../personalDataStore');
    const oldLoad = personalDataStore.ensureEnhancementReady();
    await vi.waitFor(() => expect(mocks.decrypt).toHaveBeenCalled());
    mocks.read.mockResolvedValue([row({ masterEnabled: true, neverFlag: [{ word: 'Acme', enabled: true }] })]);
    window.dispatchEvent(new CustomEvent('appSettingsMemoriesEntrySynced'));
    expect(get(personalDataStore.enhancementReady)).toBe(false);
    await personalDataStore.loadFromStorage();
    expect(words(personalDataStore)).toEqual(['Acme']);
    expect(get(personalDataStore.enhancementReady)).toBe(true);
    finishOlderRead(); await oldLoad;
    expect(words(personalDataStore)).toEqual(['Acme']);
    expect(get(personalDataStore.enhancementReady)).toBe(true);
  });

  // contract-test: direct surface=gui.web assertions=pii.web.enhanced-default-and-opt-out
  it('can hydrate from inside an initializing mutator without waiting for its own mutation', async () => {
    mocks.read.mockResolvedValue([row({ masterEnabled: true })]);
    const { personalDataStore } = await import('../personalDataStore');
    await personalDataStore.addNeverFlagWord('Acme');
    expect(words(personalDataStore)).toEqual(['Acme']);
    expect(await personalDataStore.waitForPrivacyMutations()).toBe(true);
  });

  // contract-test: direct surface=gui.web assertions=pii.web.enhanced-default-and-opt-out,pii.web.local-bounded-inference
  it('defers old sync authority until a held local opt-out write finishes, then reads the persisted opt-out', async () => {
    mocks.read.mockResolvedValue([row({ masterEnabled: true })]);
    const { personalDataStore } = await import('../personalDataStore');
    await personalDataStore.ensureEnhancementReady();
    let releaseWrite!: () => void;
    mocks.save.mockImplementationOnce(() => new Promise(resolve => { releaseWrite = () => {
      mocks.read.mockResolvedValue([row({ masterEnabled: true, neverFlag: [{ word: 'Acme', enabled: true }] })]);
      resolve(undefined);
    }; }));
    const writing = personalDataStore.addNeverFlagWord('Acme');
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalled());
    expect(words(personalDataStore)).toEqual(['Acme']);
    const published: boolean[] = [];
    const stop = personalDataStore.settings.subscribe(settings => published.push(hasAcme(settings)));
    window.dispatchEvent(new CustomEvent('appSettingsMemoriesEntrySynced'));
    const refreshing = personalDataStore.loadFromStorage();
    await Promise.resolve(); await Promise.resolve();
    expect(get(personalDataStore.enhancementReady)).toBe(false);
    expect(words(personalDataStore)).toEqual(['Acme']);
    releaseWrite(); await writing; await refreshing;
    expect(words(personalDataStore)).toEqual(['Acme']);
    expect(get(personalDataStore.enhancementReady)).toBe(true);
    expect(published).not.toContain(false);
    stop();
  });

  // contract-test: direct surface=gui.web assertions=pii.web.enhanced-default-and-opt-out,pii.web.local-bounded-inference
  it('cannot bypass a pending opt-out through another initializing settings mutation', async () => {
    mocks.read.mockResolvedValue([row({ masterEnabled: true })]);
    const { personalDataStore } = await import('../personalDataStore');
    await personalDataStore.ensureEnhancementReady();
    let releaseWrite!: () => void;
    mocks.save.mockImplementationOnce(() => new Promise(resolve => { releaseWrite = () => resolve(undefined); }));
    const writing = personalDataStore.addNeverFlagWord('Acme');
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalled());
    window.dispatchEvent(new CustomEvent('appSettingsMemoriesEntrySynced'));
    await expect(personalDataStore.toggleCategory('phone_numbers')).rejects.toThrow('not ready');
    expect(words(personalDataStore)).toEqual(['Acme']);
    expect(get(personalDataStore.enhancementReady)).toBe(false);
    releaseWrite(); await writing;
    expect(words(personalDataStore)).toEqual(['Acme']);
    expect(get(personalDataStore.enhancementReady)).toBe(false);
  });

  // contract-test: direct surface=gui.web assertions=pii.web.enhanced-default-and-opt-out,pii.web.local-bounded-inference
  it('preserves optimistic opt-out with readiness closed when its held write fails and sync still contains enabled', async () => {
    mocks.read.mockResolvedValue([row({ masterEnabled: true })]);
    const { personalDataStore } = await import('../personalDataStore');
    await personalDataStore.ensureEnhancementReady();
    let failWrite!: () => void;
    mocks.save.mockImplementationOnce(() => new Promise((_resolve, reject) => { failWrite = () => reject(new Error('storage unavailable')); }));
    const writing = personalDataStore.addNeverFlagWord('Acme');
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalled());
    const published: boolean[] = [];
    const stop = personalDataStore.settings.subscribe(settings => published.push(hasAcme(settings)));
    window.dispatchEvent(new CustomEvent('appSettingsMemoriesEntrySynced'));
    const refreshing = personalDataStore.loadFromStorage();
    expect(get(personalDataStore.enhancementReady)).toBe(false);
    failWrite(); await expect(writing).rejects.toThrow('storage unavailable'); await refreshing;
    await personalDataStore.loadFromStorage();
    expect(words(personalDataStore)).toEqual(['Acme']);
    expect(get(personalDataStore.enhancementReady)).toBe(false);
    expect(published).not.toContain(false);
    stop();
  });

  // contract-test: direct surface=gui.web assertions=pii.web.enhanced-default-and-opt-out
  it('keeps the on-device model on for anonymous users even with an old stored opt-out', async () => {
    mocks.owner = null;
    mocks.auth?.set({ isInitialized: true, isAuthenticated: false });
    mocks.profile?.set({ user_id: null });
    mocks.storageGet.mockReturnValue('false');
    const { personalDataStore } = await import('../personalDataStore');
    await personalDataStore.ensureEnhancementReady();
    expect(get(personalDataStore.enhancementReady)).toBe(true);
    expect(get(personalDataStore.settings).enhancedEnabled).toBe(true);
    expect(mocks.encrypt).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=pii.web.enhanced-default-and-opt-out
  it('keeps an old stored enhancedEnabled:false from turning the model off', async () => {
    mocks.read.mockResolvedValue([row({ masterEnabled: true, enhancedEnabled: false })]);
    const { personalDataStore } = await import('../personalDataStore');
    await personalDataStore.ensureEnhancementReady();
    expect(get(personalDataStore.settings).enhancedEnabled).toBe(true);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.highlight-choices
  it('persists never-flag words inside the encrypted settings item and supports toggle and remove', async () => {
    mocks.read.mockResolvedValue([row({ masterEnabled: true, categories: { phone_numbers: false } })]);
    const { personalDataStore } = await import('../personalDataStore');
    await personalDataStore.ensureEnhancementReady();
    await personalDataStore.addNeverFlagWord('  Acme  ');
    await personalDataStore.addNeverFlagWord('acme');
    expect(get(personalDataStore.settings).neverFlag).toEqual([{ word: 'Acme', enabled: true }]);
    // The word travels only in the encrypted payload, never in the unencrypted entry fields.
    const [entries] = mocks.save.mock.calls.at(-1)!;
    const entry = (Array.isArray(entries) ? entries[0] : entries) as Record<string, unknown>;
    expect(JSON.parse(mocks.encrypt.mock.calls.at(-1)![0])).toMatchObject({
      neverFlag: [{ word: 'Acme', enabled: true }], categories: { phone_numbers: false },
    });
    const { encrypted_item_json: _cipher, ...plainFields } = entry;
    expect(JSON.stringify(plainFields)).not.toContain('Acme');
    await personalDataStore.setNeverFlagWordEnabled('Acme', false);
    expect(get(personalDataStore.settings).neverFlag).toEqual([{ word: 'Acme', enabled: false }]);
    expect(JSON.parse(mocks.encrypt.mock.calls.at(-1)![0]).neverFlag).toEqual([{ word: 'Acme', enabled: false }]);
    await personalDataStore.removeNeverFlagWord('acme');
    expect(get(personalDataStore.settings).neverFlag).toEqual([]);
  });
});
