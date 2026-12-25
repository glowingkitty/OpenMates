/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=no_sound_in_this_flow
/**
 * Choices about where words go, kept on the device: servers in the EU first, a model switched off,
 * a server of a model switched off. After a reload of the timeline each one still holds, in what is
 * shown and in what is sent with a question. Unreadable choices let nobody in. Recorded answers.
 */
export {};
import type { ConsoleMessage, Page } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { attachShot, openTimeline } = require('./helpers/shoot-state');

const { email, password, otpKey } = getTestAccount();
const MODEL = { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' };
const OTHER = { id: 'claude-sonnet-4-6', server: 'aws_bedrock' };

type Rules = { disabled_ai_models: string[]; disabled_ai_servers: Record<string, string[]>; server_region_preference: string };

test.describe.configure({ retries: 0 });

/** The rules that went out with each question, by its words, and how many answers have ended. */
function listen(page: Page): { rulesOf: (question: string) => Rules[]; answers: () => number } {
	page.on('console', (message: ConsoleMessage) => {
		if (message.type() === 'error' && message.text().includes('[timeline')) console.log(`[page error] ${message.text().slice(0, 600)}`);
	});
	const ended = new Set<string>();
	const sent: { words: string; rules: Rules }[] = [];
	page.on('websocket', (socket) => {
		socket.on('framereceived', (frame) => {
			const text = String(frame.payload);
			if (!text.includes('is_final_chunk')) return;
			const { payload } = JSON.parse(text);
			if (payload?.is_final_chunk) ended.add(String(payload.user_message_id));
		});
		socket.on('framesent', (frame) => {
			try {
				const event = JSON.parse(String(frame.payload));
				const request = event.payload?.inference_request;
				if (request?.model_routing_restrictions) sent.push({ words: String(request.message?.content), rules: request.model_routing_restrictions });
			} catch {
				// Binary frames and heartbeats are no messages of the app.
			}
		});
	});
	return {
		rulesOf: (question) => sent.filter((one) => one.words.includes(question)).map((one) => one.rules),
		answers: () => ended.size
	};
}

async function openField(page: Page): Promise<void> {
	await openTimeline(page, 'view=timeline&day=day&theme=light', 'tl-ready');
	const field = page.getByTestId('tl-field');
	if (!(await field.isVisible())) await page.getByTestId('tl-type').click({ timeout: 60_000 });
	await expect(field).toBeFocused();
}

async function ask(page: Page, question: string): Promise<void> {
	await openField(page);
	await page.keyboard.insertText(withMockMarker(question, 'chat_flow_capital', 'instant'));
	await page.getByTestId('tl-send').click();
}

/** Leaving the page in the middle of an answer is another subject: here each one ends first. */
async function answered(page: Page, answers: () => number, count: number): Promise<void> {
	await expect.poll(answers, { timeout: 90_000 }).toBeGreaterThanOrEqual(count);
	await expect(page.locator('[data-testid="tl-card"][data-state="done"]').first()).toBeAttached({ timeout: 60_000 });
}

async function modelNames(page: Page): Promise<string> {
	await openField(page);
	await page.getByTestId('tl-model').click();
	await page.getByTestId('tl-model-chosen').click();
	await expect(page.getByTestId('tl-model-item').first()).toBeVisible();
	return page.getByTestId('tl-model-list').innerText();
}

/** The page of one model in Settings of the current app; the switch is the one people use there. */
async function switchInApp(page: Page, model: string, row: string, on: boolean): Promise<void> {
	await page.goto(`${process.env.PLAYWRIGHT_TEST_BASE_URL || ''}/#settings/ai/model/${model}`);
	const toggle = page.getByTestId('ai-model-details').getByTestId(row);
	await expect(toggle).toBeVisible({ timeout: 60_000 });
	const box = toggle.locator('input[type="checkbox"]');
	await expect(box).toBeChecked({ checked: !on });
	await toggle.click();
	await expect(box).toBeChecked({ checked: on });
}

// contract-test: tooling
test('timeline: choices about AI models and servers hold after a reload', async ({ page }: { page: Page }) => {
	test.setTimeout(12 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize({ width: 1280, height: 800 });
	const { rulesOf, answers } = listen(page);
	await installE2EServerContentOverrideGate(page, 'timeline-ai-choices');
	await loginToTestAccount(page);

	await test.step('servers in the EU first, switched off', async () => {
		await openTimeline(page, 'view=settings&set=ai', 'tl-settings');
		const eu = page.getByTestId('tl-set-eu-switch');
		await expect(eu).toBeChecked();
		await eu.click();
		await expect(eu).not.toBeChecked();
		await openTimeline(page, 'view=settings&set=ai', 'tl-settings');
		await expect(eu).not.toBeChecked();
		await attachShot(page, 'eu-off-after-reload');
		const question = 'What is the capital of Germany, servers anywhere?';
		await ask(page, question);
		await expect.poll(() => rulesOf(question).at(-1)?.server_region_preference, { timeout: 90_000 }).toBe('global');
		await answered(page, answers, 1);
		await openTimeline(page, 'view=settings&set=ai', 'tl-settings');
		await eu.click();
		await expect(eu).toBeChecked();
	});

	await test.step('a model switched off in the current app', async () => {
		expect(await modelNames(page)).toContain(MODEL.name);
		await switchInApp(page, MODEL.id, 'ai-model-enabled-toggle', false);
		expect(await modelNames(page)).not.toContain(MODEL.name);
		await attachShot(page, 'model-off-after-reload');
		const question = 'What is the capital of Germany, without one model?';
		await ask(page, question);
		await expect.poll(() => rulesOf(question).at(-1)?.disabled_ai_models, { timeout: 90_000 }).toEqual([MODEL.id]);
		expect(rulesOf(question).at(-1)?.server_region_preference, 'and the EU is preferred again').toBe('eu');
		await answered(page, answers, 2);
	});

	await test.step('a server of a model switched off in the current app', async () => {
		await switchInApp(page, OTHER.id, `ai-model-provider-option-${OTHER.server}`, false);
		const question = 'What is the capital of Germany, without one server?';
		await ask(page, question);
		await expect.poll(() => rulesOf(question).at(-1)?.disabled_ai_servers, { timeout: 90_000 }).toEqual({ [OTHER.id]: [OTHER.server] });
		await answered(page, answers, 3);
		// Still off in the current app too, and on again for the next test.
		await switchInApp(page, OTHER.id, `ai-model-provider-option-${OTHER.server}`, true);
		await switchInApp(page, MODEL.id, 'ai-model-enabled-toggle', true);
	});

	await test.step('choices that cannot be read let nobody in, and say so', async () => {
		const broken = await page.context().newPage();
		await broken.setViewportSize({ width: 390, height: 844 });
		await broken.addInitScript(() => {
			const real = IDBObjectStore.prototype.get;
			IDBObjectStore.prototype.get = function (key) {
				if (key === 'server_region_preference') throw new Error('unreadable for this test');
				return real.call(this, key);
			};
		});
		await openTimeline(broken, 'view=timeline&day=day&theme=light', 'tl-signed-out');
		await expect(broken.getByTestId('tl-signed-out').getByRole('alert').first()).toContainText('could not be read, so nothing is sent');
		await expect(broken.getByTestId('tl-bottom')).toHaveCount(0);
		await attachShot(broken, 'choices-unread');
		await broken.close();
		await openTimeline(page, 'view=timeline&day=day&theme=light', 'tl-ready');
	});
});
