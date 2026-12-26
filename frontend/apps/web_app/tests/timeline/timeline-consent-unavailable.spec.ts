// proof-video: not_required reason=development_preview_route
/**
 * /dev/timeline on a server that cannot store the consent of the one conversation: the switch is off
 * or the Rust data service is not running. The server then answers "unavailable"
 * (docs/plans/timeline-interface/wire-contract.md, section 3; chat-awareness.consent.no-implicit-discovery).
 *
 * Covers: the question is never shown, also not in the open conversation and after a reload; no chat
 * is named to the server; a sentence typed on the timeline and one typed in the conversation still
 * go out and are answered. Runs on the shipped source (switch off) and, for the missing service, on
 * a source with the switch on, without `--data-layer rust`. Words spoken in a call are not covered.
 */
/* eslint-disable @typescript-eslint/no-require-imports -- Existing shared helpers use CommonJS. */
import type { Page, TestInfo } from '@playwright/test';

const { expect, test } = require('../helpers/cookie-audit');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { getE2EDebugUrl, withMockMarker } = require('../signup-flow-helpers');

type Seen = { answers: string[]; routes: number; records: number };

function captureFrames(page: Page): Seen {
	const seen: Seen = { answers: [], routes: 0, records: 0 };
	page.on('websocket', (socket) => {
		socket.on('framesent', ({ payload }) => {
			const text = String(payload);
			if (text.includes('"orchestrator_route_get"')) seen.routes += 1;
			if (text.includes('"orchestrator_chat_records"')) seen.records += 1;
		});
		socket.on('framereceived', ({ payload }) => {
			const text = String(payload);
			if (!text.includes('"orchestrator_consent"')) return;
			const message = JSON.parse(text);
			if (message.type === 'orchestrator_consent') seen.answers.push(message.payload.state);
		});
	});
	return seen;
}

/** Opens the timeline and waits until the server has said that it cannot store a consent. */
async function openTimeline(page: Page, seen: Seen): Promise<void> {
	const before = seen.answers.length;
	await page.goto('/dev/timeline?day=day&theme=light', { waitUntil: 'domcontentloaded' });
	await expect(page.getByTestId('tl-conversation-handle')).toBeVisible({ timeout: 45_000 });
	await expect.poll(() => seen.answers.length, { timeout: 30_000 }).toBeGreaterThan(before);
}

async function type(page: Page, words: string): Promise<void> {
	if (!(await page.getByTestId('tl-field').isVisible())) await page.getByTestId('tl-type').click();
	await page.getByTestId('tl-field').click();
	await page.keyboard.insertText(withMockMarker(words, 'chat_flow_capital', 'fast'));
	await page.getByTestId('tl-send').click();
}

async function picture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await page.evaluate(() => document.fonts.ready);
	await testInfo.attach(name, { body: await page.screenshot(), contentType: 'image/png' });
}

// contract-test: direct surface=gui.web assertions=chat-awareness.consent.no-implicit-discovery
test('without the consent service nobody is asked and every sentence still goes out', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(300_000);
	await page.setViewportSize({ width: 390, height: 844 });
	const seen = captureFrames(page);
	const question = page.getByTestId('tl-conversation-consent');
	await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
	await loginToTestAccount(page);

	await openTimeline(page, seen);
	await type(page, 'What is the capital of France?');
	await expect(page.locator('[data-hero="true"]')).toHaveAttribute('data-state', 'done', { timeout: 90_000 });
	await expect(page.getByTestId('tl-conversation')).toHaveCount(0);
	await picture(page, testInfo, '01-timeline-answered');

	await page.getByTestId('tl-conversation-handle').click();
	await expect(page.getByTestId('tl-conversation')).toBeVisible();
	await type(page, 'What is the capital of France?');
	await expect(page.getByTestId('tl-conversation-user')).toHaveCount(1, { timeout: 30_000 });
	await expect(page.getByTestId('tl-conversation-answer')).toHaveCount(1, { timeout: 60_000 });
	await expect(question).toHaveCount(0);
	await picture(page, testInfo, '02-conversation-answered');

	await openTimeline(page, seen);
	if (!(await page.getByTestId('tl-conversation').isVisible())) await page.getByTestId('tl-conversation-handle').click();
	await expect(page.getByTestId('tl-conversation-answer')).toHaveCount(1, { timeout: 60_000 });
	await expect(question).toHaveCount(0);

	expect(new Set(seen.answers), 'the server stores no consent').toEqual(new Set(['unavailable']));
	expect(seen.routes, 'no chat is named to the server').toBe(0);
	expect(seen.records, 'no message carries chat records').toBe(0);
});
