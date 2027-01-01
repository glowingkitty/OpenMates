/**
 * Shared steps of the two test files for the timeline's call and conversation:
 * timeline-call-conversation.spec.ts (opened by its address) and
 * ../../voice-call-timeline.spec.ts (the call itself, in the voice test setup).
 */
/* eslint-disable @typescript-eslint/no-require-imports -- Existing shared helpers use CommonJS. */
const { expect } = require('../../helpers/cookie-audit');
const { withMockMarker } = require('../../signup-flow-helpers');
import type { Locator, Page, TestInfo } from '@playwright/test';

export const DEVICES = [
	{ name: 'phone', size: { width: 390, height: 844 } },
	{ name: 'laptop', size: { width: 1280, height: 800 } }
] as const;

/** An account without a chat opens on its first screen, which has no conversation; it asks its first question there. */
export async function openTimeline(page: Page, theme: 'light' | 'dark'): Promise<void> {
	const open = (): Promise<unknown> => page.goto(`/dev/timeline?day=day&theme=${theme}`, { waitUntil: 'domcontentloaded' });
	const handle = page.getByTestId('tl-conversation-handle');
	const first = page.getByTestId('tl-first');
	await open();
	// Until its chats are read, an account without any shows the handle too.
	const chats = page.locator('[data-testid="tl-timeline"][data-ready="true"]:not([data-count="0"])');
	await expect
		.poll(async () => (await first.isVisible()) || ((await chats.count()) > 0 && (await handle.isVisible())), { timeout: 45_000 })
		.toBe(true);
	if (await first.isVisible()) {
		await askCapital(page);
		await expect(first, 'the first answer has taken the place of the picture').toHaveCount(0, { timeout: 90_000 });
		await open();
	}
	await expect(handle).toBeVisible({ timeout: 45_000 });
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

/** The camera of a call sits behind the plus: open the menu, then press the camera entry with the given press. */
export async function switchCamera(page: Page, press: (target: Locator) => Promise<void>): Promise<void> {
	await press(page.getByTestId('tl-call-plus'));
	await press(page.getByTestId('tl-call-camera-toggle'));
}
