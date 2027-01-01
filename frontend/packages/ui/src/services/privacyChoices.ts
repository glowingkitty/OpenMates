/**
 * Privacy protection choices shared by every place that builds detection options:
 * category defaults (city names and organisations are off), and the never-flag list
 * stored inside the encrypted pii_detection_settings item.
 * Spec: specifications/features/pii-protection/specification.yml (pii.composer.category-choices, pii.composer.highlight-choices).
 * Pure module without store imports, so services can use it without import cycles.
 */

/** One entry of the "Never flagged" list. A disabled word stays listed but is not applied. */
export interface NeverFlagWord {
  word: string;
  enabled: boolean;
}

/** Default category choices. Keys missing from old stored settings resolve to these. */
export const DEFAULT_PII_CATEGORIES: Record<string, boolean> = {
  // What counts as personal
  names: true,
  addresses: true,
  cities: false,
  organisations: false,
  government_ids: true,
  drivers_licenses: true,
  imei_numbers: true,
  email_addresses: true,
  phone_numbers: true,
  credit_card_numbers: true,
  iban_bank_account: true,
  tax_id_vat: true,
  crypto_wallets: true,
  social_security_numbers: true,
  passport_numbers: true,
  // For developers
  api_keys: true,
  jwt_tokens: true,
  private_keys: true,
  generic_secrets: true,
  ip_addresses: true,
  mac_addresses: true,
  user_at_hostname: true,
  home_folder: true,
};

/** Secret categories: always hidden, whatever is stored and whether protection is on. */
export const SECRET_PII_CATEGORIES: ReadonlySet<string> = new Set(["api_keys", "jwt_tokens", "private_keys", "generic_secrets"]);

/** Resolves a category toggle; keys missing from old stored settings use the default. Secrets are always on. */
export function isPIICategoryOn(categories: Record<string, boolean> | undefined, category: string): boolean {
  if (SECRET_PII_CATEGORIES.has(category)) return true;
  return categories?.[category] ?? DEFAULT_PII_CATEGORIES[category] ?? true;
}

/**
 * Categories that are off, with defaults applied for keys the stored settings lack.
 * Secret categories are never in the set; with `masterEnabled` false every other category is.
 */
export function disabledPIICategories(categories: Record<string, boolean> | undefined, masterEnabled = true): Set<string> {
  const keys = new Set([...Object.keys(DEFAULT_PII_CATEGORIES), ...Object.keys(categories ?? {})]);
  return new Set([...keys].filter((key) => !SECRET_PII_CATEGORIES.has(key) && (!masterEnabled || !isPIICategoryOn(categories, key))));
}

/** Normalises a stored never-flag list (old items have none; plain strings count as enabled). */
export function sanitizeNeverFlag(value: unknown): NeverFlagWord[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: NeverFlagWord[] = [];
  for (const item of value) {
    const word = typeof item === "string" ? item : (item as { word?: unknown })?.word;
    if (typeof word !== "string" || !word.trim() || seen.has(word.trim().toLowerCase())) continue;
    seen.add(word.trim().toLowerCase());
    result.push({ word: word.trim(), enabled: typeof item === "string" ? true : (item as { enabled?: unknown }).enabled !== false });
  }
  return result;
}

/** Words of a stored never-flag list that are switched on: the detection option `neverFlag`. */
export function activeNeverFlagWords(value: unknown): string[] {
  return sanitizeNeverFlag(value).filter((entry) => entry.enabled).map((entry) => entry.word);
}
