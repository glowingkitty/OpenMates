// Replaces src/i18n/setup.ts inside the Apple card renderer bundle.
//
// The web setup bundles every locale as a lazy chunk and reads browser and
// account preferences. Here the native app owns the language: it calls
// OMCards.configure({ locale }) and the locale JSON is read from the app's own
// i18n resources through the renderer URL scheme (/i18n/<code>.json), so no
// locale is duplicated in this bundle.

import { addMessages, init, locale, register, waitLocale } from 'svelte-i18n';
import { get, writable } from 'svelte/store';
import enMessages from '../../src/i18n/locales/en.json';
import { LANGUAGE_CODES, isRtlLanguage } from '../../src/i18n/languages';

async function loadLocale(code: string): Promise<Record<string, unknown>> {
  const response = await fetch(`./i18n/${encodeURIComponent(code)}.json`);
  if (!response.ok) throw new Error(`locale ${code} unavailable (${response.status})`);
  return response.json();
}

addMessages('en', enMessages as never);
for (const code of LANGUAGE_CODES) {
  if (code !== 'en') register(code, () => loadLocale(code) as never);
}
init({ fallbackLocale: 'en', initialLocale: 'en', warnOnMissingMessages: false });

export const languagePreferenceMode = writable<'auto' | 'manual' | 'account'>('manual');

export function getCurrentLanguage(): string {
  return get(locale) ?? 'en';
}

export function getDetectedBrowserLanguage(): string {
  return getCurrentLanguage();
}

/** The native app's language; the only way the renderer changes locale. */
export async function setRendererLanguage(code: string): Promise<string> {
  const target = LANGUAGE_CODES.includes(code) ? code : 'en';
  await locale.set(target);
  await waitLocale(target);
  document.documentElement.setAttribute('lang', target);
  document.documentElement.setAttribute('dir', isRtlLanguage(target) ? 'rtl' : 'ltr');
  return target;
}

export async function setAppLanguagePreference(choice: string): Promise<string> {
  return setRendererLanguage(choice);
}

export async function applyAccountLanguage(value: string | null | undefined): Promise<string> {
  return setRendererLanguage(value ?? 'en');
}

export async function setupI18n(): Promise<void> {
  await waitLocale(getCurrentLanguage());
}
