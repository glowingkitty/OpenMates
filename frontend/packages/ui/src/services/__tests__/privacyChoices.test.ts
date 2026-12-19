import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PII_CATEGORIES, activeNeverFlagWords, disabledPIICategories, isPIICategoryOn, sanitizeNeverFlag,
} from '../privacyChoices';

describe('privacy protection category choices', () => {
  // contract-test: supporting surface=gui.web assertions=pii.composer.category-choices,pii.composer.highlight-choices
  it('turns cities and organisations off for legacy settings missing those keys', () => {
    expect(DEFAULT_PII_CATEGORIES.cities).toBe(false);
    expect(DEFAULT_PII_CATEGORIES.organisations).toBe(false);
    expect(isPIICategoryOn({ names: true }, 'cities')).toBe(false);
    expect(isPIICategoryOn(undefined, 'organisations')).toBe(false);
    expect(isPIICategoryOn({}, 'names')).toBe(true);
    expect(isPIICategoryOn({}, 'unknown_future_category')).toBe(true);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.category-choices,pii.composer.highlight-choices

  it('lets an explicit stored choice override the default', () => {
    expect(isPIICategoryOn({ cities: true }, 'cities')).toBe(true);
    expect(isPIICategoryOn({ names: false }, 'names')).toBe(false);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.category-choices,pii.composer.highlight-choices

  it('lists disabled categories with defaults applied', () => {
    expect(disabledPIICategories(undefined)).toEqual(new Set(['cities', 'organisations']));
    expect(disabledPIICategories({ cities: true, phone_numbers: false })).toEqual(new Set(['organisations', 'phone_numbers']));
    expect(disabledPIICategories({ custom_key: false })).toEqual(new Set(['cities', 'organisations', 'custom_key']));
  });
});

describe('never-flag word list', () => {
  // contract-test: supporting surface=gui.web assertions=pii.composer.category-choices,pii.composer.highlight-choices
  it('returns an empty list for missing or malformed values', () => {
    expect(sanitizeNeverFlag(undefined)).toEqual([]);
    expect(sanitizeNeverFlag('Acme')).toEqual([]);
    expect(sanitizeNeverFlag([null, 3, { word: 4 }, '   ', { word: '' }])).toEqual([]);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.category-choices,pii.composer.highlight-choices

  it('trims, dedupes case-insensitively and keeps the first spelling', () => {
    expect(sanitizeNeverFlag([{ word: '  Acme ', enabled: true }, { word: 'acme', enabled: false }, 'ACME', 'Berlin']))
      .toEqual([{ word: 'Acme', enabled: true }, { word: 'Berlin', enabled: true }]);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.category-choices,pii.composer.highlight-choices

  it('treats legacy plain strings as enabled and only an explicit false as disabled', () => {
    expect(sanitizeNeverFlag(['Acme', { word: 'Berlin' }, { word: 'Paris', enabled: false }]))
      .toEqual([{ word: 'Acme', enabled: true }, { word: 'Berlin', enabled: true }, { word: 'Paris', enabled: false }]);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.category-choices,pii.composer.highlight-choices

  it('applies only enabled words', () => {
    expect(activeNeverFlagWords([{ word: 'Acme', enabled: true }, { word: 'Paris', enabled: false }, 'Berlin']))
      .toEqual(['Acme', 'Berlin']);
    expect(activeNeverFlagWords(undefined)).toEqual([]);
  });
});
