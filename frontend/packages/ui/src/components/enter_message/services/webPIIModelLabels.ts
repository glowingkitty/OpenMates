/**
 * Builds the label list the on-device model is asked to find for every scan.
 *
 * The model is always asked for the full set it was tuned with: a measured
 * long mail lost every name when cities and states were left out of the list,
 * because the labels compete. Categories the user turned off are dropped after
 * the scan by the shared merge (`disabledCategories` in webPIIMatches.ts and
 * the Rust core), so a lone city is still never flagged while cities are off.
 * Organisations are the one addition: ORG is asked for only while that
 * category is on, as it never was part of the tuned set.
 */
import { get } from 'svelte/store';
import { isPIICategoryOn, personalDataStore } from '../../../stores/personalDataStore';

/** The tuned label set, asked for whatever the category choices are. */
export const BASE_WEB_PII_MODEL_LABELS: readonly string[] = [
  'GIVEN_NAME', 'SURNAME', 'STREET_NAME', 'BUILDING_NUMBER', 'SECONDARY_ADDRESS', 'CITY', 'STATE', 'ZIP_CODE',
  'EMAIL', 'PHONE', 'CREDIT_CARD', 'BANK_ACCOUNT', 'ROUTING_NUMBER', 'IP_ADDRESS', 'GOVERNMENT_ID', 'PASSPORT',
  'DRIVERS_LICENSE', 'TAX_ID', 'SSN', 'IMEI',
];

/** Model labels for the given category toggles (missing keys use the product defaults). */
export function buildWebPIIModelLabels(categories: Record<string, boolean>): string[] {
  const labels = [...BASE_WEB_PII_MODEL_LABELS];
  if (isPIICategoryOn(categories, 'organisations')) labels.push('ORG');
  return labels;
}

/** Model labels for the current user settings. */
export function currentWebPIIModelLabels(): string[] {
  return buildWebPIIModelLabels(get(personalDataStore.settings).categories);
}
