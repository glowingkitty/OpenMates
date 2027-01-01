import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppsRequestDeps } from '../rustCore/apps/rustAppsRequest';

const mocks = vi.hoisted(() => ({
  deps: undefined as AppsRequestDeps | undefined,
  settings: { masterEnabled: true, categories: {}, neverFlag: [] },
}));
const store = vi.hoisted(() => (value: () => unknown) => ({
  subscribe: (run: (value: unknown) => void) => { run(value()); return () => {}; },
}));
vi.mock('../../stores/authState', () => ({ authStore: store(() => ({ isAuthenticated: true })) }));
vi.mock('../../stores/userProfile', () => ({ userProfile: store(() => ({ user_id: 'alice-id' })) }));
vi.mock('../../stores/embedPIIStore', () => ({ getActivePIIMappingsForRewrite: () => [] }));
vi.mock('../../stores/personalDataStore', () => ({ personalDataStore: {
  waitForPrivacyMutations: async () => true, settings: store(() => mocks.settings), enabledEntries: store(() => []),
} }));
vi.mock('../rustCore/apps/rustAppsRequest', () => ({
  runRustAppsWorkspaceRequest: async (_options: unknown, deps: AppsRequestDeps) => { mocks.deps = deps; },
}));

import { runAppsWorkspaceRequest } from '../appsWorkspaceRequestService';

const SAMPLE_KEY = 'sk-abcdefghijklmnopqrstuvwxyz123456';
const MAIL = 'person@example.test';

describe('private details in a request on the Apps page', () => {
  beforeEach(() => {
    mocks.deps = undefined;
    // Placeholders need a new id each; the shared test setup always answers with the same one.
    let id = 0;
    vi.spyOn(crypto, 'randomUUID').mockImplementation(() => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}`);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  // contract-test: direct surface=gui.web assertions=pii.secrets.always-hidden
  it.each([[true, false], [false, true]])('with protection %s the secret is hidden', async (masterEnabled, mailStays) => {
    mocks.settings = { ...mocks.settings, masterEnabled };
    await runAppsWorkspaceRequest({ appId: 'web', text: 'x', guest: false });
    const privacy = await mocks.deps!.requestPrivacy(true);
    const safe = await privacy.protect(`Use ${SAMPLE_KEY} and write to ${MAIL}`);
    expect(safe).not.toContain(SAMPLE_KEY);
    expect(safe.includes(MAIL)).toBe(mailStays);
  });
});
