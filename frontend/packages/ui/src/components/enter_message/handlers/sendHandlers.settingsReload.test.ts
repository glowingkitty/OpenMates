/**
 * A message sent while the first sync after a page reload reads the privacy settings again
 * (TASK-4211). Reading the same settings again must not stop the send; changed settings, another
 * account or another team must; and no scan made during the reading may count as the check.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get, writable } from 'svelte/store';

const mocks = vi.hoisted(() => ({
  team: { teamId: null as string | null, epoch: 0 },
  detect: vi.fn(),
  contexts: 0,
  stores: {} as Record<string, import('svelte/store').Writable<unknown>>,
}));

vi.mock('../../../stores/personalDataStore', () => {
  mocks.stores.ready = writable<unknown>(true);
  mocks.stores.settings = writable<unknown>({});
  mocks.stores.entries = writable<unknown>([]);
  return { personalDataStore: { settings: mocks.stores.settings, enhancementReady: mocks.stores.ready, enabledEntries: mocks.stores.entries } };
});
vi.mock('../../../stores/authStore', () => {
  mocks.stores.auth = writable<unknown>({ isAuthenticated: true });
  return { authStore: mocks.stores.auth };
});
vi.mock('../../../stores/userProfile', () => {
  mocks.stores.profile = writable<unknown>({ user_id: 'alice-id' });
  return { userProfile: mocks.stores.profile };
});
vi.mock('../../../stores/signupState', () => ({ forcedLogoutInProgress: writable(false) }));
vi.mock('../../../stores/embedPIIStore', () => ({ getActivePIIMappingsForRewrite: () => [] }));
vi.mock('../../../stores/teamStore', () => ({
  activeTeamContext: writable({ teamId: null, epoch: 0 }),
  activeTeamId: writable(null),
  getActiveTeamContextSnapshot: () => ({ ...mocks.team }),
  isActiveTeamContext: (teamId: string | null, epoch: number) => mocks.team.teamId === teamId && mocks.team.epoch === epoch,
}));
vi.mock('../services/webPIIDetectionService', () => ({
  WEB_PII_MAX_ENHANCED_CHARS: 2_048,
  // As in the real one: made while the settings are read, it stays without the on-device model.
  createWebPIIScanContext: () => ({ purpose: 'send' as const, number: ++mocks.contexts, enhancedEnabled: get(mocks.stores.ready) }),
  isWebPIIModelEnabled: () => true,
  isWebPIIModelSupported: () => true,
  resetWebPIIDetector: vi.fn(),
  detectPIIForWeb: mocks.detect,
}));
vi.mock('../../../services/voiceCall', () => ({ voiceCallController: writable({ status: 'idle' }) }));
vi.mock('../../../services/preparedPrivacyForSend', () => ({ registerPersonalPrivacyExclusions: vi.fn() }));
vi.mock('../../../services/chatSyncService', () => ({ chatSyncService: {}, recordSendPreparationPhase: vi.fn() }));
vi.mock('../../../services/sendersChatMessages', () => ({ isPreflightAcknowledgementTimeout: vi.fn(() => false) }));
vi.mock('../../../services/db', () => ({ chatDB: {} }));
vi.mock('../../../services/teamService', () => ({ isTeamAIInvocation: vi.fn(() => false), wrapTeamChatKey: vi.fn() }));
vi.mock('../../../services/cryptoService', () => ({ encryptWithChatKey: vi.fn() }));
vi.mock('../../../services/encryption/ChatKeyManager', () => ({ chatKeyManager: {} }));
vi.mock('../../../services/embedStore', () => ({ embedStore: {} }));
vi.mock('../../../services/chatListCache', () => ({ chatListCache: {} }));
vi.mock('../../../services/drafts/draftSave', () => ({ clearCurrentDraft: vi.fn(), saveDraftDebounced: { cancel: vi.fn() } }));
vi.mock('../../../services/drafts/draftState', () => ({ draftEditorUIState: writable({}) }));
vi.mock('../../../services/anonymousChatStorage', () => ({ AnonymousFreeUsageExhaustedError: class extends Error {}, anonymousChatStorage: {} }));
vi.mock('../../../services/tracing/setup', () => ({ getTracer: vi.fn() }));
vi.mock('../../../services/earlyProjectRoutingForSend', () => ({ beginFreshProjectRoutingForSend: vi.fn(), forgetFreshProjectRoutingForSend: vi.fn() }));
vi.mock('../../../services/projectFocusSendPreflight', () => ({ extractProjectFocusSendIntent: vi.fn(), ProjectFocusSendPreflightError: class extends Error {} }));
vi.mock('../services/urlMetadataService', () => ({ createEmbedFromUrl: vi.fn() }));
vi.mock('../../../demo_chats/convertToChat', () => ({ isPublicChat: vi.fn(() => false) }));
vi.mock('../../../stores/serverStatusStore', () => ({ refreshAnonymousFreeUsageStatus: vi.fn(), markAnonymousFreeUsageExhausted: vi.fn() }));
vi.mock('@tiptap/core', () => ({ Extension: { create: vi.fn() } }));

import { redactForRouting } from './sendHandlers';
import { PRIVACY_SETTINGS_READ_LIMIT_MS } from './privacySettingsReading';

const SETTINGS = { masterEnabled: true, enhancedEnabled: true, neverFlag: [], categories: {} };
const WORDS = 'Write to person@example.test';
const FOUND = [{ type: 'EMAIL', match: 'person@example.test', id: 'one', startIndex: 9, endIndex: 28, placeholder: '[EMAIL_1]' }];
const store = (name: string) => mocks.stores[name]!;

/** The first scan stays open until the test has started reading the settings again. */
function holdFirstScan(whileRead: 'finds nothing' | 'is dropped') {
  let finish!: () => void;
  mocks.detect.mockImplementationOnce(() => new Promise((resolve, reject) => {
    finish = () => whileRead === 'finds nothing' ? resolve([]) : reject(Object.assign(new Error('reset'), { name: 'WebPIIResetError' }));
  }));
  mocks.detect.mockResolvedValue(FOUND);
  return () => finish();
}

describe('sending while the privacy settings are read again', () => {
  beforeEach(() => {
    mocks.detect.mockReset();
    mocks.team = { teamId: null, epoch: 0 };
    store('settings').set(structuredClone(SETTINGS));
    store('entries').set([]);
    store('auth').set({ isAuthenticated: true });
    store('profile').set({ user_id: 'alice-id' });
    store('ready').set(true);
  });
  afterEach(() => { vi.useRealTimers(); });

  // contract-test: direct surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.web.local-bounded-inference
  it.each(['finds nothing', 'is dropped'] as const)('makes a complete new check when the scan %s during the reading', async (whileRead) => {
    const finish = holdFirstScan(whileRead);
    const checked = redactForRouting(WORDS);
    await vi.waitFor(() => expect(mocks.detect).toHaveBeenCalledOnce());
    store('ready').set(false);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.detect).toHaveBeenCalledOnce();
    store('settings').set(structuredClone(SETTINGS));
    store('ready').set(true);
    expect((await checked)?.markdown).toBe('Write to [EMAIL_1]');
    expect(mocks.detect).toHaveBeenCalledTimes(2);
    const [first, second] = mocks.detect.mock.calls.map((call) => call[2].number);
    expect(second).not.toBe(first);
    expect(mocks.detect.mock.calls[1][2].enhancedEnabled).toBe(true);
  });

  // contract-test: direct surface=gui.web assertions=pii.web.local-bounded-inference
  it('does not count a scan when the settings were read again and ready before it ended', async () => {
    const finish = holdFirstScan('finds nothing');
    const checked = redactForRouting(WORDS);
    await vi.waitFor(() => expect(mocks.detect).toHaveBeenCalledOnce());
    store('ready').set(false);
    store('ready').set(true);
    finish();
    expect((await checked)?.markdown).toBe('Write to [EMAIL_1]');
  });

  // contract-test: direct surface=gui.web assertions=pii.web.enhanced-default-and-opt-out,message-input.send.ownership
  it.each([
    ['the settings changed', () => { store('settings').set({ ...SETTINGS, categories: { EMAIL: false } }); store('ready').set(true); }],
    ['a personal entry was added', () => { store('entries').set([{ id: 'e', type: 'name', textToHide: 'Ada', replaceWith: 'NAME', enabled: true }]); store('ready').set(true); }],
    ['another account is signed in', () => { store('profile').set({ user_id: 'bob-id' }); }],
    ['the person signed out', () => { store('auth').set({ isAuthenticated: false }); }],
    ['another team is open', () => { mocks.team = { teamId: 'team-b', epoch: 1 }; store('ready').set(true); }],
  ])('stops as before when %s', async (_what, change) => {
    const finish = holdFirstScan('finds nothing');
    const checked = redactForRouting(WORDS).then(() => null, (error: Error) => error.name);
    await vi.waitFor(() => expect(mocks.detect).toHaveBeenCalledOnce());
    store('ready').set(false);
    finish();
    await Promise.resolve();
    change();
    expect(await checked).toBe('PrivacySendContextChangedError');
    expect(mocks.detect).toHaveBeenCalledOnce();
  });

  // contract-test: supporting surface=gui.web assertions=pii.web.local-bounded-inference
  it('stops when the settings do not come back', async () => {
    const finish = holdFirstScan('finds nothing');
    vi.useFakeTimers();
    const checked = redactForRouting(WORDS).then(() => null, (error: Error) => error.name);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.detect).toHaveBeenCalledOnce();
    store('ready').set(false);
    finish();
    await vi.advanceTimersByTimeAsync(PRIVACY_SETTINGS_READ_LIMIT_MS + 1);
    expect(await checked).toBe('PrivacySendContextChangedError');
  });

  // contract-test: supporting surface=gui.web assertions=pii.web.local-bounded-inference
  it('still reports a failed check when the settings were not read again', async () => {
    mocks.detect.mockRejectedValue(new Error('model stopped'));
    await expect(redactForRouting(WORDS)).rejects.toThrow('model stopped');
    expect(mocks.detect).toHaveBeenCalledOnce();
  });
});
