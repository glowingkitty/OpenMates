import { describe, expect, it } from 'vitest';
import { detectPII } from '../piiDetectionService';
import { disabledPIICategories } from '../../../../services/privacyChoices';

const SECRET_KEYS = ['api_keys', 'jwt_tokens', 'private_keys', 'generic_secrets'];
const TEXT = 'key sk-abcdefghijklmnopqrstuvwxyz123456 and mail jane.doe@example.org';

describe('secrets are always hidden', () => {
  // contract-test: direct surface=gui.web assertions=pii.secrets.always-hidden
  it('ignores a stored off for every secret category', () => {
    const stored = Object.fromEntries(SECRET_KEYS.map((key) => [key, false]));
    const disabled = disabledPIICategories(stored);
    expect(SECRET_KEYS.some((key) => disabled.has(key))).toBe(false);
    const matches = detectPII(TEXT, { disabledCategories: new Set(SECRET_KEYS) });
    expect(matches.some((match) => match.match.startsWith('sk-'))).toBe(true);
  });

  // contract-test: direct surface=gui.web assertions=pii.secrets.always-hidden
  it('still hides secrets and nothing else when the master switch is off', () => {
    const disabled = disabledPIICategories(Object.fromEntries(SECRET_KEYS.map((key) => [key, false])), false);
    expect(SECRET_KEYS.some((key) => disabled.has(key))).toBe(false);
    expect(disabled.has('email_addresses')).toBe(true);
    const matches = detectPII(TEXT, { disabledCategories: disabled });
    expect(matches.some((match) => match.match.startsWith('sk-'))).toBe(true);
    expect(matches.some((match) => match.match === 'jane.doe@example.org')).toBe(false);
  });
});
