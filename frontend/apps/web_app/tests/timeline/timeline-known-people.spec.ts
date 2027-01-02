/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=no_sound_in_this_flow
/**
 * Private details on the timeline with the real on-device check: a question about a well-known
 * person leaves the device as it was typed, a private person's name and phone number never do.
 * (Specification pii.composer.known-people-not-private)
 */
export {};
import type { Page, TestInfo, WebSocket } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');

const { email, password, otpKey } = getTestAccount();
const PHONE = { width: 390, height: 844 };
/** The first check loads the model, so the first message may wait for it. */
const DECIDED_MS = 120_000;

/** `own` are words of the question that are never replaced: they tell it from a resend of an earlier one. */
const BOTH = { own: 'asks about', words: 'Sabine Koch asks about Albert Einstein' };
const FAMOUS = { own: 'When was', words: 'When was Albert Einstein born?' };
const PRIVATE = { own: 'Remind me to call', words: 'Remind me to call Sabine Koch, 0151 23456789' };

type Frame = { type?: string; payload?: { message_id?: string; inference_request?: { message?: { content?: string } } } };
type Traffic = { raw: string[]; asked: string[]; confirmed: string[] };

/** What the page hands to the server over its live connection, and which messages it confirms. */
function recordTraffic(page: Page): Traffic {
	const traffic: Traffic = { raw: [], asked: [], confirmed: [] };
	const read = (payload: string | Buffer): Frame => {
		const text = payload.toString();
		return text.startsWith('{') ? JSON.parse(text) : {};
	};
	page.on('websocket', (socket: WebSocket) => {
		socket.on('framesent', ({ payload }: { payload: string | Buffer }) => {
			traffic.raw.push(payload.toString());
			const content = read(payload).payload?.inference_request?.message?.content;
			if (typeof content === 'string') traffic.asked.push(content);
		});
		socket.on('framereceived', ({ payload }: { payload: string | Buffer }) => {
			const frame = read(payload);
			if (frame.type === 'chat_message_confirmed') traffic.confirmed.push(String(frame.payload?.message_id));
		});
	});
	return traffic;
}

test.beforeAll(() => ensureIsolatedRecoveryEpoch('timeline/timeline-known-people.spec.ts'));

// contract-test: direct surface=gui.web assertions=pii.composer.known-people-not-private
test('timeline: a well-known name is sent as typed, a private name and number are not', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize(PHONE);
	const traffic = recordTraffic(page);
	await loginToTestAccount(page);
	await installE2EServerContentOverrideGate(page, 'timeline-known-people');

	/** Asks in a fresh visit and returns the words of exactly this question as they left the device. */
	const ask = async (
		{ own, words }: { own: string; words: string },
		picture: string,
		whileWaiting: () => Promise<void> = async () => {}
	): Promise<string> => {
		await page.goto('/dev/timeline?day=day');
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
		await page.getByTestId('tl-type').click();
		await expect(page.getByTestId('tl-field')).toBeFocused();
		await page.keyboard.press('ControlOrMeta+A');
		await page.keyboard.insertText(withMockMarker(words, 'chat_flow_capital', 'slow'));
		const confirmed = traffic.confirmed.length;
		await page.getByTestId('tl-send').click();
		const left = () => traffic.asked.find((content) => content.includes(own));
		await expect.poll(left, { timeout: DECIDED_MS, message: `"${own}" was sent` }).toBeTruthy();
		await whileWaiting();
		// Leaving before the confirmation would make the next visit resend this question.
		await expect.poll(() => traffic.confirmed.length, { timeout: 60_000, message: `"${own}" was confirmed` }).toBeGreaterThan(confirmed);
		await testInfo.attach(`${picture}.png`, { body: await page.screenshot(), contentType: 'image/png' });
		return left()!;
	};

	await test.step('in one message the private name is replaced and the well-known name is not', async () => {
		// The person sees their own words: the stand-in is only for what leaves the device.
		const sent = await ask(BOTH, 'both', async () => {
			const card = page.locator('[data-testid="tl-card"]', { has: page.locator('[data-testid="tl-card-bubble"][data-from="me"]') }).first();
			const bubble = card.getByTestId('tl-card-bubble').first();
			await expect(bubble).toContainText('Sabine Koch asks about');
			await expect(bubble).not.toContainText('[PERSON_NAME_');
			await testInfo.attach('waiting-card.png', { body: await page.screenshot(), contentType: 'image/png' });
			if ((await card.innerText()).includes('[PERSON_NAME_')) {
				testInfo.annotations.push({ type: 'open', description: 'the title line of the waiting card still shows the stand-in' });
			}
		});
		expect(sent).toContain('asks about Albert Einstein');
		expect(sent).not.toMatch(/Sabine|Koch/);
	});

	await test.step('a question about a well-known person leaves as it was typed', async () => {
		expect(await ask(FAMOUS, 'well-known')).toContain(FAMOUS.words);
	});

	await test.step('a private name and number do not leave the device', async () => {
		expect(await ask(PRIVATE, 'private')).not.toMatch(/Sabine|Koch|0151|23456789/);
	});

	for (const text of traffic.raw) expect(text).not.toMatch(/Sabine|0151 23456789/);
});
