// figma-visual-proof: not-required. Tests exercise authorized context reads.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';

const mocks = vi.hoisted(() => ({
  activeFocus: vi.fn(), getProject: vi.fn(), contents: vi.fn(), settings: vi.fn(),
  readHead: vi.fn(), removeEmbed: vi.fn(), receipt: vi.fn(), approve: vi.fn(), decrypt: vi.fn(), encrypt: vi.fn(),
  executeOverride: null as null | ((...args: unknown[]) => Promise<unknown>),
}));
vi.mock('../hostedProjectFileExecutor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hostedProjectFileExecutor')>();
  return { ...actual, executeHostedProjectFileJob: (...args: Parameters<typeof actual.executeHostedProjectFileJob>) =>
    mocks.executeOverride ? mocks.executeOverride(...args) : actual.executeHostedProjectFileJob(...args) };
});
vi.mock('../../config/api', () => ({ getApiEndpoint: (path: string) => `https://api.test${path}` }));
vi.mock('../../stores/authStore', async () => {
  const { writable } = await import('svelte/store');
  return { authStore: writable({ isAuthenticated: true }) };
});
vi.mock('../../stores/userProfile', async () => {
  const { writable } = await import('svelte/store');
  const userProfile = writable({ user_id: 'owner', encrypted_settings: 'existing-ciphertext' });
  return { userProfile, updateProfile: (patch: object) => userProfile.update((value) => ({ ...value, ...patch })) };
});
vi.mock('../../stores/activeChatStore', () => ({ activeChatStore: { get: () => 'chat-1' } }));
vi.mock('../encryption/MetadataEncryptor', () => ({ decryptWithMasterKey: mocks.decrypt, encryptWithMasterKey: mocks.encrypt }));
vi.mock('../encryption/ChatKeyManager', () => ({ chatKeyManager: { getKey: async () => new Uint8Array(32).fill(7) } }));
vi.mock('../cryptoService', () => ({ decryptWithEmbedKey: mocks.decrypt, encryptWithEmbedKey: async () => 'opaque-embed-ciphertext', wrapEmbedKeyWithChatKey: async () => 'wrapped-key' }));
vi.mock('../projectService', () => ({
  getActiveProjectFocus: mocks.activeFocus, getProject: mocks.getProject, getProjectContents: mocks.contents,
  beginProjectInventoryRead: (projectId: string, teamId: string | null) => {
    const project = mocks.getProject(projectId, { teamId });
    return { project, contents: project.then((record: unknown) => mocks.contents(record, { teamId })) };
  },
  getProjectSettings: mocks.settings, readEncryptedProjectFile: mocks.readHead,
  getProjectFileRevisionReceipt: mocks.receipt, approveProjectWrite: mocks.approve,
  removeEmbedFromProject: mocks.removeEmbed,
}));

import { authStore } from '../../stores/authStore';
import { userProfile } from '../../stores/userProfile';
import { serializeRuleDocument } from '../../utils/ruleDocuments';
import { deleteExpiredProjectMemories, collectCustomRuleDocuments, collectMemoryCatalog, personalDocumentMemoryEntries, listPersonalRuleDocuments, savePersonalRuleDocument, saveProjectMarkdownDocument, readActiveProjectMarkdownDocuments } from '../ruleDocumentService';
import { collectProjectFocusCatalog, collectPrivateFocusForRequest, collectProjectReferenceDocuments, collectProjectGuidanceForRequest } from '../agenticProjectContextService';
import { createProjectSendInventory } from '../projectSendInventory';

const guide = '---\ntitle: Private Python practices\ndescription: Private reusable service practices.\nwhen_to_use: Writing Python services.\n---\n- Preserve cancellation.\n- Release resources.\n';
const personal = { id: 'personal:r1', document: guide };
const project = { project_id: 'p1', projectKey: new Uint8Array(32).fill(8) };
const focus = { active: true, project_id: 'p1', team_id: null };

describe('encrypted private Rule transport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.stubGlobal('crypto', webcrypto);
    authStore.set({ isAuthenticated: true, isInitialized: true });
    userProfile.update((value) => ({ ...value, user_id: 'owner', encrypted_settings: 'existing-ciphertext' }));
    mocks.decrypt.mockResolvedValue(JSON.stringify({ rule_documents: [personal], topic_preferences: { version: 1 } }));
    mocks.encrypt.mockResolvedValue('new-opaque-ciphertext');
    mocks.activeFocus.mockResolvedValue(null);
    mocks.getProject.mockResolvedValue(project);
    mocks.contents.mockResolvedValue({ folders: [], items: [{
      project_item_id: 'project-rule-id', item_type: 'embed', target_id: 'embed-rule-id', displayName: '',
      metadata: { path: '.openmates/rules/r1.md' }, encrypted: {},
    }] });
    mocks.settings.mockResolvedValue({ settings: {} });
    mocks.readHead.mockResolvedValue({ content: { code: guide }, revision: 1, embedKey: new Uint8Array(32), hasInitialHistory: true });
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.selection.source-scoped
  it('never reads Project catalog or bodies before authoritative activation', async () => {
    expect(await collectCustomRuleDocuments({ chatId: 'chat-1', projectId: 'p1' })).toEqual([]);
    expect(mocks.getProject).not.toHaveBeenCalled();
    expect(mocks.contents).not.toHaveBeenCalled();
    expect(mocks.readHead).not.toHaveBeenCalled();
    authStore.set({ isAuthenticated: false, isInitialized: true });
    expect(await collectCustomRuleDocuments({ chatId: 'chat-1' })).toEqual([]);
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.selection.source-scoped,app-memories.load-modes
  it('refreshes personal Memory metadata changed while Project documents are pending', async () => {
    let finishProject!: (rows: []) => void;
    const projectDocuments = new Promise<[]>(resolve => { finishProject = resolve; });
    const catalog = collectMemoryCatalog(projectDocuments);
    try {
      expect(mocks.decrypt).toHaveBeenCalledWith('existing-ciphertext');
      userProfile.update(value => ({ ...value, encrypted_settings: 'updated-ciphertext' }));
      mocks.decrypt.mockResolvedValue(JSON.stringify({ memory_documents: [] }));
    } finally {
      finishProject([]);
    }
    expect(await catalog).toEqual([]);
    expect(mocks.decrypt).toHaveBeenCalledWith('updated-ciphertext');
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.selection.source-scoped
  it('does not re-fetch file revisions when the scoped Project contains no Memory documents', async () => {
    mocks.activeFocus.mockResolvedValue(focus);
    mocks.contents.mockResolvedValue({ folders: [], items: [] });
    expect(await collectCustomRuleDocuments({ chatId: 'chat-1', projectId: 'p1' })).toEqual([]);
    expect(mocks.contents).toHaveBeenCalledTimes(1);
    expect(mocks.readHead).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=projects.focus.default-owned,app-memories.selection.source-scoped
  it('uses one send-scoped initial focus request across all four context collectors', async () => {
    const first = mocks.activeFocus('chat-1');
    const initialFocus = vi.fn(() => first);
    const results = await Promise.all([
      collectCustomRuleDocuments({ chatId: 'chat-1', initialFocus }),
      collectProjectFocusCatalog({ chatId: 'chat-1', initialFocus }),
      collectPrivateFocusForRequest({ chatId: 'chat-1', text: 'Hello', initialFocus }),
      collectProjectReferenceDocuments({ chatId: 'chat-1', text: 'Hello', initialFocus }),
    ]);
    expect(results).toEqual([[], [], [], []]);
    expect(initialFocus).toHaveBeenCalledTimes(4);
    expect(mocks.activeFocus).toHaveBeenCalledExactlyOnceWith('chat-1');
    expect(mocks.readHead).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.selection.source-scoped
  it('drops Project documents revoked while the encrypted file is being read', async () => {
    mocks.activeFocus.mockResolvedValue(focus);
    mocks.readHead.mockImplementation(async () => {
      mocks.activeFocus.mockResolvedValue(null);
      return { content: { code: guide }, revision: 1, embedKey: new Uint8Array(32), hasInitialHistory: true };
    });
    expect(await collectCustomRuleDocuments({ chatId: 'chat-1', projectId: 'p1' })).toEqual([]);
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.selection.source-scoped,projects.focus.default-owned
  it('does not treat a shared initial focus as permission to read Project bodies', async () => {
    const initialFocus = vi.fn(async () => focus as never);
    mocks.activeFocus.mockResolvedValue(null);
    await expect(collectCustomRuleDocuments({ chatId: 'chat-1', projectId: 'p1', initialFocus }))
      .rejects.toThrow('rule_project_activation_required');
    expect(initialFocus).toHaveBeenCalledTimes(1);
    expect(mocks.activeFocus).toHaveBeenCalledTimes(1);
    expect(mocks.readHead).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=projects.focus.default-owned,app-memories.selection.source-scoped
  it('shares one inventory for both send collectors while starting settings independently', async () => {
    const active = { ...focus, focus_id: 'default', activation_id: 'activation-1', activated_at: 1 } as const;
    mocks.activeFocus.mockResolvedValue(active);
    let finishInventory!: (contents: { items: []; folders: [] }) => void;
    mocks.contents.mockImplementationOnce(() => new Promise(resolve => { finishInventory = resolve; }));
    const inventory = createProjectSendInventory('chat-1');
    const input = { chatId: 'chat-1', initialFocus: async () => active, inventory };
    const pending = Promise.all([
      collectCustomRuleDocuments(input),
      collectProjectGuidanceForRequest({ ...input, text: 'Change the heading in index.html' }),
    ]);

    await vi.waitFor(() => {
      expect(mocks.contents).toHaveBeenCalledTimes(1);
      expect(mocks.settings).toHaveBeenCalledTimes(1);
    });
    finishInventory({ items: [], folders: [] });

    expect(await pending).toEqual([[], [[], [], []]]);
    expect(mocks.getProject).toHaveBeenCalledTimes(1);
    expect(mocks.contents).toHaveBeenCalledTimes(1);
    expect(mocks.activeFocus).toHaveBeenCalledTimes(2);
    expect(mocks.readHead).not.toHaveBeenCalled();
    expect(inventory.isStale()).toBe(false);
  });

  // contract-test: supporting surface=gui.web assertions=projects.focus.default-owned,app-memories.selection.source-scoped
  it('shares simultaneous Focus checks only before the authorized request starts', async () => {
    const active = { ...focus, focus_id: 'default', activation_id: 'activation-1', activated_at: 1 } as const;
    const updated = { ...active, activation_id: 'activation-2' };
    let finishFirst!: (value: typeof active) => void;
    mocks.activeFocus.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
      .mockResolvedValueOnce(updated);
    const inventory = createProjectSendInventory('chat-1', {
      focus: active, project: project as Awaited<ReturnType<typeof import('../projectService').getProject>>,
      contents: { items: [], folders: [] }, revision: 'r1', settings: await mocks.settings(),
    });

    const first = inventory.readInitialFreshFocus();
    const simultaneous = inventory.readInitialFreshFocus();
    expect(mocks.activeFocus).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(mocks.activeFocus).toHaveBeenCalledTimes(1));

    expect(await inventory.readInitialFreshFocus()).toEqual(updated);
    finishFirst(active);
    expect(await Promise.all([first, simultaneous])).toEqual([active, active]);
    expect(mocks.activeFocus).toHaveBeenCalledTimes(2);
  });

  // contract-test: supporting surface=gui.web assertions=projects.focus.default-owned,app-memories.selection.source-scoped
  it('drops the shared inventory when the same Project gets a new activation', async () => {
    const active = { ...focus, focus_id: 'default', activation_id: 'activation-1', activated_at: 1 } as const;
    mocks.activeFocus.mockResolvedValue({ ...active, activation_id: 'activation-2' });
    const inventory = createProjectSendInventory('chat-1');
    const input = { chatId: 'chat-1', initialFocus: async () => active, inventory };

    expect(await Promise.all([
      collectCustomRuleDocuments(input),
      collectProjectGuidanceForRequest({ ...input, text: 'Change the heading in index.html' }),
    ])).toEqual([[], [[], [], []]]);
    expect(inventory.isStale()).toBe(true);
    expect(mocks.contents).toHaveBeenCalledTimes(1);
    expect(mocks.readHead).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=projects.focus.default-owned,app-memories.selection.source-scoped
  it('still validates a shared-inventory Memory after its body is read', async () => {
    const active = { ...focus, focus_id: 'default', activation_id: 'activation-1', activated_at: 1 } as const;
    mocks.activeFocus.mockResolvedValueOnce(active).mockResolvedValue({ ...active, activation_id: 'activation-2' });
    const inventory = createProjectSendInventory('chat-1');
    const input = { chatId: 'chat-1', initialFocus: async () => active, inventory };

    expect(await collectCustomRuleDocuments(input)).toEqual([]);
    expect(mocks.activeFocus).toHaveBeenCalledTimes(2);
    expect(mocks.readHead).toHaveBeenCalledTimes(1);
    expect(inventory.isStale()).toBe(true);
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.selection.source-scoped,projects.focus.default-owned
  it('overlaps a same-activation check with the inventory and still checks Focus before reading a body', async () => {
    const admitted = { ...focus, focus_id: 'default', activation_id: 'activation-1', activated_at: 1 } as const;
    let confirm!: (value: typeof admitted) => void;
    mocks.activeFocus.mockResolvedValue(admitted).mockImplementationOnce(() => new Promise(resolve => { confirm = resolve; }));
    const pending = collectCustomRuleDocuments({ chatId: 'chat-1', initialFocus: async () => admitted });
    await vi.waitFor(() => {
      expect(mocks.activeFocus).toHaveBeenCalledExactlyOnceWith('chat-1');
      expect(mocks.contents).toHaveBeenCalledTimes(1);
      expect(mocks.settings).toHaveBeenCalledTimes(1);
    });
    expect(mocks.readHead).not.toHaveBeenCalled();
    confirm(admitted);
    expect(await pending).toEqual([expect.objectContaining({ id: 'project-rule-id', document: guide })]);
    expect(mocks.activeFocus).toHaveBeenCalledTimes(3);
    expect(mocks.readHead).toHaveBeenCalledTimes(1);
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.selection.source-scoped,projects.focus.default-owned
  it('does not read a body if the Project is still selected under a different activation', async () => {
    const before = { ...focus, focus_id: 'default', activation_id: 'activation-1', activated_at: 1 } as const;
    mocks.activeFocus.mockResolvedValue({ ...before, activation_id: 'activation-2' });
    await expect(collectCustomRuleDocuments({ chatId: 'chat-1', initialFocus: async () => before }))
      .rejects.toThrow('rule_project_activation_required');
    expect(mocks.readHead).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.selection.source-scoped,app-memories.definition.context-documents
  it('preserves existing encrypted account namespaces and sends only ciphertext', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ success: true }));
    const saved = await savePersonalRuleDocument({ id: personal.id, document: guide + '- Verify errors.\n' });
    expect(saved.id).toBe(personal.id);
    const plaintext = JSON.parse(mocks.encrypt.mock.calls[0][0]);
    expect(plaintext.topic_preferences).toEqual({ version: 1 });
    expect(plaintext.memory_documents[0].document).toContain('Verify errors.');
    expect(plaintext.rule_documents[0].document).toBe(guide);
    const body = String(fetchMock.mock.calls[0][1]?.body);
    expect(body).toBe(JSON.stringify({ encrypted_settings: 'new-opaque-ciphertext' }));
    expect(body).not.toContain('Private Python');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/v1/settings/encrypted-account');
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.selection.source-scoped
  it('fences an account change while encrypting so no previous-owner settings are sent', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    mocks.encrypt.mockImplementation(async () => {
      userProfile.update((value) => ({ ...value, user_id: 'different-owner', encrypted_settings: 'different-ciphertext' }));
      return 'new-opaque-ciphertext';
    });
    await expect(savePersonalRuleDocument({ id: personal.id, document: guide })).rejects.toThrow('rule_settings_changed');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.selection.source-scoped
  it('drops personal payloads if the owner changes during the activation check', async () => {
    mocks.activeFocus.mockImplementation(async () => {
      userProfile.update((value) => ({ ...value, user_id: 'different-owner' }));
      return null;
    });
    expect(await collectCustomRuleDocuments({ chatId: 'chat-1' })).toEqual([]);
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.selection.source-scoped,projects.focus.default-owned
  it('requires approval of the actual draft before an always-ask Project write', async () => {
    mocks.activeFocus.mockResolvedValue(focus);
    mocks.settings.mockResolvedValue({ settings: { writeMode: 'always_ask' } });
    await expect(saveProjectMarkdownDocument({ chatId: 'chat-1', projectId: 'p1', path: '.openmates/focuses/new/SKILL.md',
      document: guide, metadata: {} })).rejects.toThrow('project_document_approval_required');
    expect(mocks.approve).not.toHaveBeenCalled();
    expect(mocks.readHead).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=focus-modes.project-recommendation-catalog
  it('stores an approval for an approved always-ask save but none for an apply-and-show Project', async () => {
    mocks.activeFocus.mockResolvedValue(focus);
    mocks.contents.mockResolvedValue({ folders: [], items: [] });
    mocks.approve.mockRejectedValue(new Error('approval-posted'));
    mocks.settings.mockResolvedValue({ settings: {}, writeMode: 'always_ask' });
    const save = () => saveProjectMarkdownDocument({ chatId: 'chat-1', projectId: 'p1', path: '.openmates/focuses/new/SKILL.md',
      document: guide, metadata: {}, saveApproved: true });
    await expect(save()).rejects.toThrow('approval-posted');
    expect(mocks.approve).toHaveBeenCalledTimes(1);

    mocks.approve.mockClear();
    mocks.settings.mockResolvedValue({ settings: {}, writeMode: 'apply_and_show' });
    // The server answers 409 PROJECT_WRITE_APPROVAL_NOT_REQUIRED to an approval here, so none is sent.
    mocks.executeOverride = async () => { throw new Error('write-executed'); };
    try {
      await expect(save()).rejects.toThrow('write-executed');
    } finally {
      mocks.executeOverride = null;
    }
    expect(mocks.approve).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.selection.source-scoped
  it('rejects a changed embed revision before proposing the Markdown write', async () => {
    mocks.activeFocus.mockResolvedValue(focus);
    await expect(saveProjectMarkdownDocument({ chatId: 'chat-1', projectId: 'p1', path: '.openmates/rules/r1.md',
      document: guide, metadata: {}, expectedEmbedRevision: 2, saveApproved: true })).rejects.toThrow('project_document_changed');
    expect(mocks.approve).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.selection.source-scoped
  it('checks the existing private path policy before decrypting selected Markdown bodies', async () => {
    mocks.activeFocus.mockResolvedValue(focus);
    mocks.settings.mockResolvedValue({ settings: { file_access: { private_paths: ['.openmates/rules/r1.md'] } } });
    await expect(readActiveProjectMarkdownDocuments({ chatId: 'chat-1', projectId: 'p1',
      requests: [{ itemId: 'project-rule-id', path: '.openmates/rules/r1.md' }] })).rejects.toThrow();
    expect(mocks.readHead).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.selection.source-scoped
  it('fails closed when encrypted file access settings cannot be decoded', async () => {
    mocks.activeFocus.mockResolvedValue(focus);
    mocks.settings.mockResolvedValue({ settings: {}, encrypted: { encrypted_settings: 'broken-ciphertext' } });
    mocks.decrypt.mockResolvedValue('not JSON');
    await expect(readActiveProjectMarkdownDocuments({ chatId: 'chat-1', projectId: 'p1',
      requests: [{ itemId: 'project-rule-id', path: '.openmates/rules/r1.md' }] })).rejects.toThrow('rule_project_unavailable');
    expect(mocks.readHead).not.toHaveBeenCalled();
  });
});

// contract-test: supporting surface=gui.web assertions=app-memories.compatibility.legacy-documents,app-memories.conversation.explicit-approval
it('merges legacy account Memories once and exposes entries only to the private permission path', async () => {
  const updated = guide + '- Updated practice.\n';
  mocks.decrypt.mockResolvedValue(JSON.stringify({rule_documents: [personal], memory_documents: [{...personal, document: updated}]}));
  expect((await listPersonalRuleDocuments()).map(memory => memory.document)).toEqual([updated]);
  const entries = await personalDocumentMemoryEntries();
  expect(entries).toHaveLength(1);
  expect(entries[0].app_id).toBe('openmates');
  expect(entries[0].settings_group).toBe('memories');
  expect(entries[0].item_value.document).toBe(updated);
  mocks.activeFocus.mockResolvedValue(null);
  expect(await collectCustomRuleDocuments({chatId: 'chat-1'})).toEqual([]);
});

// contract-test: direct surface=gui.web assertions=app-memories.expiry.client-enforced
it('deletes Project memories as soon as they are expired', async () => {
  const now = Date.parse('2026-06-20T00:00:00Z');
  const doc = (validUntil: string) => `---\ntitle: Temp\nvalid_until: '${validUntil}'\n---\nBody\n`;
  const rule = (id: string, validUntil: string) => ({ id, source: 'project' as const, project_id: 'p1', document: doc(validUntil) });
  mocks.getProject.mockResolvedValue(project);
  mocks.contents.mockResolvedValue({ folders: [], items: [
    { project_item_id: 'item-old', target_id: 'embed-old', metadata: {} },
    { project_item_id: 'item-recent', target_id: 'embed-recent', metadata: {} },
    { project_item_id: 'item-live', target_id: 'embed-live', metadata: {} },
  ] });
  const deleted = await deleteExpiredProjectMemories({ projectId: 'p1', teamId: null, documents: [
    rule('item-old', '2026-06-01T00:00:00Z'), rule('item-recent', '2026-06-18T00:00:00Z'), rule('item-live', '2026-06-21T00:00:00Z'),
  ] }, now);
  expect(deleted).toBe(2);
  expect(mocks.removeEmbed).toHaveBeenCalledTimes(2);
  expect(mocks.removeEmbed).toHaveBeenCalledWith('p1', 'embed-old', { teamId: undefined });
  expect(mocks.removeEmbed).toHaveBeenCalledWith('p1', 'embed-recent', { teamId: undefined });
});

describe('Project Memory load modes', () => {
  const memoryFor = (mode: 'auto_include' | 'ask_first' | 'mention_only') => serializeRuleDocument({
    title: `Project ${mode}`, when_to_use: 'Release work.', body: '- Check the changelog.', load_mode: mode,
  });
  async function collect(mode: 'auto_include' | 'ask_first' | 'mention_only') {
    mocks.activeFocus.mockResolvedValue(focus);
    mocks.contents.mockResolvedValue({ folders: [], items: [{
      project_item_id: 'project-item-1', item_type: 'embed', target_id: 'embed-1', displayName: '',
      metadata: { path: '.openmates/memories/m1.md' }, encrypted: {},
    }] });
    mocks.readHead.mockResolvedValue({ content: { code: memoryFor(mode) }, revision: 1, embedKey: new Uint8Array(32), hasInitialHistory: true });
    const documents = await collectCustomRuleDocuments({ chatId: 'chat-1' });
    return { documents, catalog: await collectMemoryCatalog(documents) };
  }
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('crypto', webcrypto);
    authStore.set({ isAuthenticated: true, isInitialized: true });
    userProfile.update((value) => ({ ...value, user_id: 'owner', encrypted_settings: 'existing-ciphertext' }));
    mocks.decrypt.mockResolvedValue(JSON.stringify({ memory_documents: [] }));
    mocks.getProject.mockResolvedValue(project);
    mocks.settings.mockResolvedValue({ settings: {} });
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.load-modes
  it('sends the body of an Auto include Project Memory and does not catalog it', async () => {
    const { documents, catalog } = await collect('auto_include');
    expect(documents.map((item) => item.id)).toEqual(['project-item-1']);
    expect(catalog).toEqual([]);
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.load-modes
  it('catalogs an Ask first Project Memory without its body', async () => {
    const { documents, catalog } = await collect('ask_first');
    expect(documents).toEqual([]);
    expect(catalog).toEqual([{ id: 'project-item-1', title: 'Project ask_first', when_to_use: 'Release work.', load_mode: 'ask_first', source: 'project' }]);
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.load-modes
  it('neither sends nor catalogs a Mention only Project Memory', async () => {
    const { documents, catalog } = await collect('mention_only');
    expect(documents).toEqual([]);
    expect(catalog).toEqual([]);
  });
});
