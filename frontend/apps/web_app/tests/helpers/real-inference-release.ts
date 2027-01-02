/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
// contract-test-file: tooling
/**
 * Default model for release journeys that run unchanged in real-inference CI.
 *
 * The original journeys send plain, unmentioned messages, so the user's default
 * AI models decide which provider answers. The keyed stack holds only the
 * real-inference providers, so the signed-in test user saves the lane's model
 * (Anthropic direct first, Gemini fallback) as the default for all three
 * tiers, exactly like a person would in Settings. Nothing in the journey or its
 * assertions changes.
 *
 * Tests: frontend/apps/web_app/tests/real-inference-release-*.spec.ts
 */

export {};

import type { Page, TestType } from '@playwright/test';

const { expect } = require('@playwright/test');
const { realInferenceModel } = require('./real-inference-model');

/** Register a hook that saves the lane's default models once the test user is signed in. */
function useRealInferenceDefaultModel(test: TestType<{ page: Page }, object>): void {
	let saved: Promise<void> | null = null;

	test.beforeEach(({ page }) => {
		const model = realInferenceModel('simple').cliId;
		const apiUrl = process.env.PLAYWRIGHT_TEST_API_URL || 'http://localhost:8000';
		const appUrl = process.env.PLAYWRIGHT_TEST_BASE_URL || 'http://localhost:5173';
		// The journey signs in through its own UI; the endpoint answers 401 until then.
		saved = expect
			.poll(
				async () => {
					const response = await page.request.post(`${apiUrl}/v1/settings/ai-model-defaults`, {
						headers: { Origin: appUrl },
						data: {
							default_ai_model_simple: model,
							default_ai_model_complex: model,
							default_ai_model_most_demanding: model
						}
					});
					return response.ok();
				},
				{ message: `saving ${model} as the default model after sign-in`, timeout: 150_000, intervals: [1000] }
			)
			.toBe(true);
		// A failed save surfaces in afterEach; keep an early rejection from being unhandled.
		saved.catch(() => undefined);
	});

	test.afterEach(async () => {
		if (saved) await saved;
		saved = null;
	});
}

module.exports = { useRealInferenceDefaultModel };
