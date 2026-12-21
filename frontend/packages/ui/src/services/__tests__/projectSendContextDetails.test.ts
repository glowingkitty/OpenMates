// figma-visual-proof: not-required. Tests cover private send preparation.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { collectProjectSendContextDetails } from '../projectSendContextDetails';
import type { PreparedPersonalProjectInventory } from '../projectService';

const mocks = vi.hoisted(() => ({
  currentFocus: vi.fn(), guidance: vi.fn(), documents: vi.fn(), catalog: vi.fn(), design: vi.fn(),
}));

vi.mock('../projectService', () => ({ getActiveProjectFocus: mocks.currentFocus }));
vi.mock('../sendTaskPlanPrewarm', () => ({
  readPersonalTaskPlanContext: () => { throw new Error('Task and Plan reads belong to inline context preparation'); },
}));
vi.mock('../projectSendInventory', () => ({ createProjectSendInventory: () => ({ isStale: () => false }) }));
vi.mock('../agenticProjectContextService', () => ({ collectProjectGuidanceForRequest: mocks.guidance }));
vi.mock('../ruleDocumentService', () => ({
  collectCustomRuleDocuments: mocks.documents,
  collectMemoryCatalog: mocks.catalog,
}));
vi.mock('../designSourceForTurn', () => ({ collectDesignSource: mocks.design }));

function prepared(metadata: Record<string, unknown> = { path: 'index.html' }, folders: unknown[] = []) {
  return {
    focus: { project_id: 'project', activation_id: 'current' },
    contents: { items: [{ metadata, displayName: 'Page' }], folders },
  } as unknown as PreparedPersonalProjectInventory;
}

function details(inventory: PreparedPersonalProjectInventory | null, isCurrent = () => true) {
  return collectProjectSendContextDetails('chat', 'Update the page.', isCurrent, Promise.resolve(inventory), vi.fn());
}

describe('confirmed Project inventory during send', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.guidance.mockResolvedValue([[], [], []]);
    mocks.documents.mockResolvedValue([]);
    mocks.catalog.mockResolvedValue([{ source: 'personal', id: 'memory' }]);
    mocks.design.mockResolvedValue(null);
  });

  // contract-test: supporting surface=gui.web assertions=projects.focus.default-owned,app-memories.selection.source-scoped
  it('keeps Personal Memory and design collection without reading Project bodies for root files', async () => {
    const result = await details(prepared());
    expect(result.memoryDocs).toEqual([]);
    expect(result.memoryCatalog).toEqual([{ source: 'personal', id: 'memory' }]);
    expect(result.focusCatalog).toEqual([]);
    expect(result.focusDocs).toEqual([]);
    expect(result.projectDocs).toEqual([]);
    expect(mocks.design).toHaveBeenCalledOnce();
    expect(mocks.currentFocus).not.toHaveBeenCalled();
    expect(mocks.documents).not.toHaveBeenCalled();
    expect(mocks.guidance).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=projects.focus.default-owned,app-memories.selection.source-scoped
  it.each([
    null,
    prepared({ path: '.openmates/memories/work.md' }),
    prepared({ path: 'index.html', display_path: '.openmates/focuses/work/SKILL.md' }),
    prepared({ file_path: '.openmates\\rules\\work.md' }),
    prepared({ path: 'index.html' }, [{ name: 'Resources' }]),
    prepared({ path: '.gitignore' }),
    prepared({ path: 12 }),
  ])('keeps normal Project checks when the inventory cannot exclude guidance (%j)', async inventory => {
    await details(inventory);
    expect(mocks.documents).toHaveBeenCalledOnce();
    expect(mocks.guidance).toHaveBeenCalledOnce();
  });

  // contract-test: supporting surface=gui.web assertions=message-input.send.ownership
  it('rejects a stale owner before using any prepared context', async () => {
    await expect(details(prepared(), () => false)).rejects.toThrow('owner changed');
    expect(mocks.guidance).not.toHaveBeenCalled();
    expect(mocks.catalog).not.toHaveBeenCalled();
  });
});
