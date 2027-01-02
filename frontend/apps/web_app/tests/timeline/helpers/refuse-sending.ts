/**
 * Makes a question stay in the field: the privacy settings keep arriving while it is checked for private
 * details, so no check counts and the app gives up after its last try (MOST_SCANS_FOR_SETTINGS in
 * packages/ui sendHandlers.ts). A single arrival only makes the app check again.
 */
import type { Page } from '@playwright/test';

/** Longer than reading the settings takes, shorter than a check of a question. */
const EVERY_MS = 40;

export async function refuseSending(page: Page, on: boolean): Promise<void> {
	await page.evaluate(
		({ on, every }) => {
			const marked = window as Window & { settingsArriving?: number };
			window.clearInterval(marked.settingsArriving);
			if (!on) return;
			marked.settingsArriving = window.setInterval(() => window.dispatchEvent(new CustomEvent('appSettingsMemoriesSyncReady', { detail: {} })), every);
		},
		{ on, every: EVERY_MS }
	);
}
