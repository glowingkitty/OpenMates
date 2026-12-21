// contract-test: supporting surface=gui.web assertions=pii.composer.category-choices
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../../stores/personalDataStore', async () => {
  const { DEFAULT_PII_CATEGORIES, isPIICategoryOn } = await import('../../../../services/privacyChoices');
  return { isPIICategoryOn, personalDataStore: { settings: { subscribe(run: (v: unknown) => void) { run({ categories: { ...DEFAULT_PII_CATEGORIES } }); return () => undefined; } } } };
});

import { BASE_WEB_PII_MODEL_LABELS, buildWebPIIModelLabels } from '../webPIIModelLabels';

describe('buildWebPIIModelLabels', () => {
  // contract-test: supporting surface=gui.web assertions=pii.composer.category-choices
  it('always asks the model for the full tuned set, so turning cities off does not cost names', () => {
    const labels = buildWebPIIModelLabels({ cities: false, names: true });
    expect(labels).toEqual(expect.arrayContaining([...BASE_WEB_PII_MODEL_LABELS]));
    expect(labels).toContain('CITY');
    expect(labels).toContain('GIVEN_NAME');
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.category-choices
  it('asks for organisations only while that category is on', () => {
    expect(buildWebPIIModelLabels({})).not.toContain('ORG');
    expect(buildWebPIIModelLabels({ organisations: true })).toContain('ORG');
  });
});
