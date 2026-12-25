/**
 * Shared steps of the two test files for the timeline's call and conversation:
 * timeline-call-conversation.spec.ts (opened by its address) and
 * ../../voice-call-timeline.spec.ts (the call itself, in the voice test setup).
 */
/* eslint-disable @typescript-eslint/no-require-imports -- Existing shared helpers use CommonJS. */
const { expect } = require('../../helpers/cookie-audit');
const { withMockMarker } = require('../../signup-flow-helpers');
import type { Page, TestInfo } from '@playwright/test';

export const DEVICES = [
	{ name: 'phone', size: { width: 390, height: 844 } },
	{ name: 'laptop', size: { width: 1280, height: 800 } }
] as const;

export async function openTimeline(page: Page, theme: 'light' | 'dark'): Promise<void> {
	await page.goto(`/dev/timeline?day=day&theme=${theme}`, { waitUntil: 'domcontentloaded' });
	await expect(page.getByTestId('tl-conversation-handle')).toBeVisible({ timeout: 45_000 });
}

export async function askCapital(page: Page): Promise<void> {
	await page.getByTestId('tl-type').click();
	await page.getByTestId('tl-field').click();
	await page.keyboard.insertText(withMockMarker('What is the capital of Germany?', 'chat_flow_capital', 'fast'));
	await page.getByTestId('tl-send').click();
}

/** Waits for a gliding view change to end: until then the page shows two states and takes no tap. */
export async function glideOver(page: Page): Promise<void> {
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					document
						.getAnimations()
						.filter((a) => (a.effect as KeyframeEffect | null)?.pseudoElement?.startsWith('::view-transition')).length
			)
		)
		.toBe(0);
}

export async function picture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await glideOver(page);
	await page.evaluate(() => document.fonts.ready);
	await testInfo.attach(name, { body: await page.screenshot(), contentType: 'image/png' });
}

/** What the call did with the encryption core: 'opened', 'closed' (its own) or 'reused' (the app's). */
export async function callCore(page: Page): Promise<string[]> {
	return page.evaluate(() =>
		performance
			.getEntriesByType('mark')
			.filter((entry) => entry.name.startsWith('openmates:timeline:call-core-'))
			.map((entry) => entry.name.split('call-core-')[1])
	);
}

export async function acknowledgeVoice(page: Page): Promise<void> {
	const saved = await page.evaluate(async (apiUrl: string) => {
		const response = await fetch(`${apiUrl}/v1/settings/voice-processing-ack`, {
			method: 'POST',
			credentials: 'include',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ version: 3 })
		});
		return response.ok && (await response.json()).acknowledged === true;
	}, process.env.PLAYWRIGHT_TEST_API_URL!);
	expect(saved, 'save the voice processing acknowledgement').toBe(true);
}
