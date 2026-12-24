/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
/**
 * Drawing on an opened result and dictating into the text field on the timeline interface,
 * with a real signed-in account. The picture is really uploaded, encrypted and decrypted; the
 * microphone is Chromium's fake one speaking a test sentence. The speech-to-text answer is
 * mocked at the socket, because the isolated stack has no speech provider: what is tested is
 * this page's part, not how well speech is understood.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const path = require('node:path');
const { test: auditedTest, expect } = require('../helpers/cookie-audit');
const { withProofAudio, proofAudioLaunchArgs } = require('../helpers/proof-audio');
const { installRealtimeTranscriptionMock } = require('../helpers/realtime-transcription-mock');
const { getTestAccount, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { createProject } = require('../helpers/project-quick-create');
const { naturalProjectName } = require('../helpers/project-names');
const { seedPictureAnswer } = require('./helpers/seed-picture-answer');

const test = withProofAudio(auditedTest);
test.use({ launchOptions: { args: proofAudioLaunchArgs() }, permissions: ['microphone'] });

const { email, password, otpKey } = getTestAccount();
const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 800 };
const PICTURE = path.resolve(__dirname, '../fixtures/golden_gate_bridge.jpg');

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await testInfo.attach(`${name}.png`, { body: await page.screenshot({ type: 'png' }), contentType: 'image/png' });
}

async function openTimeline(page: Page): Promise<void> {
	await page.goto('/dev/timeline');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
}

/**
 * The server allows the microphone only for the document opened at `/` (Permissions-Policy in
 * hooks.server.ts). Following a link inside the app keeps that document, so the microphone
 * stays allowed; opening /dev/timeline by its address does not allow it.
 */
async function openTimelineFromStart(page: Page): Promise<void> {
	await page.goto('/');
	await expect(page.getByTestId('message-editor').first()).toBeAttached({ timeout: 60_000 });
	await page.evaluate(() => {
		(window as unknown as { tlSameDocument: boolean }).tlSameDocument = true;
		const a = document.createElement('a');
		a.href = '/dev/timeline';
		document.body.append(a);
		a.click();
		a.remove();
	});
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
	expect(
		await page.evaluate(() => (window as unknown as { tlSameDocument?: boolean }).tlSameDocument),
		'the timeline opened without loading a new document'
	).toBe(true);
}

const cardIds = (page: Page): Promise<string[]> =>
	page.getByTestId('tl-card').evaluateAll((els: Element[]) => els.map((el) => el.getAttribute('data-card-id') ?? ''));

/** Draws a line across the opened picture with the mouse. */
async function draw(page: Page, from: [number, number], to: [number, number]): Promise<void> {
	const box = await page.getByTestId('tl-ink').boundingBox();
	if (!box) throw new Error('The ink layer has no box');
	await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1]);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps: 8 });
	await page.mouse.up();
}

// contract-test: tooling
test('timeline card: draw on a picture and send the marked screenshot', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(10 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	page.on('console', (message: { type(): string; text(): string }) => {
		const words = message.text();
		if (message.type() === 'error' || (message.type() === 'warning' && /embed|image/i.test(words))) {
			console.log(`[browser] ${words.slice(0, 300)}`);
		}
	});
	await page.setViewportSize(PHONE);
	await loginToTestAccount(page);
	await openTimeline(page);
	let chatId = '';

	await test.step('a chat with a picture as its result', async () => {
		await page.getByTestId('tl-plus').click();
		await page.getByTestId('tl-plus-photo-input').setInputFiles(PICTURE);
		await expect(page.locator('[data-testid="tl-field"] img')).toBeVisible();
		await page.getByTestId('tl-field').focus();
		await page.keyboard.press('Control+End');
		await page.keyboard.insertText(withMockMarker('Which bridge is this?', 'chat_flow_capital'));
		await page.getByTestId('tl-send').click();
		await expect(page.getByTestId('tl-field')).toBeHidden({ timeout: 120_000 });
		await expect.poll(async () => (await cardIds(page)).filter(Boolean).length, { timeout: 30_000 }).toBeGreaterThan(0);
		const source = (await cardIds(page)).filter(Boolean).at(-1) ?? '';
		const helper = await page.context().newPage();
		chatId = await seedPictureAnswer(helper, source, 'Bridge at sunset', 'The [Golden Gate Bridge](wiki:Golden_Gate_Bridge) in the evening light, seen from the south.');
		await helper.close();
		await openTimeline(page);
		await page.locator(`[data-testid="tl-card"][data-card-id="${chatId}"]`).first().click({ timeout: 60_000 });
		await expect(page.locator('[data-testid="tl-result-holder"] img')).toBeVisible({ timeout: 60_000 });
		await expect(page.getByTestId('tl-pens')).toBeVisible();
		await shot(page, testInfo, 'picture-result');
	});

	await test.step('an explained word opens its article and closes back to the card', async () => {
		// The isolated stack cannot reach the encyclopedia, so only opening and closing is checked.
		await page.getByTestId('tl-result-details').getByTestId('wiki-inline-link').click();
		const article = page.getByTestId('tl-article');
		await expect(article).toBeVisible();
		await expect(article).toContainText('Golden Gate Bridge');
		await shot(page, testInfo, 'article');
		await page.keyboard.press('Escape');
		await expect(article).toBeHidden();
		await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', chatId);
	});

	await test.step('strokes appear on the picture and can be undone', async () => {
		const strokes = page.locator('[data-testid="tl-ink"] path');
		await page.getByTestId('tl-pen-red').click();
		await expect(page.getByTestId('tl-pen-red')).toHaveAttribute('aria-pressed', 'true');
		await draw(page, [0.2, 0.3], [0.7, 0.5]);
		await expect(strokes).toHaveCount(1);
		await draw(page, [0.3, 0.7], [0.8, 0.7]);
		await expect(strokes).toHaveCount(2);
		await page.getByTestId('tl-pen-undo').click();
		await expect(strokes).toHaveCount(1);
		await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', chatId);
		await shot(page, testInfo, 'drawing');
	});

	await test.step('opening the field takes the marked screenshot along, closing gives it back', async () => {
		const drawn = page.locator('[data-testid="tl-field"] img.drawn');
		await page.getByTestId('tl-type').click();
		await expect(drawn).toHaveCount(1);
		await expect(drawn).toHaveCSS('opacity', '1');
		await shot(page, testInfo, 'drawing-in-field');
		await page.getByTestId('tl-field-close').click();
		await expect(page.locator('[data-testid="tl-ink"] path')).toHaveCount(1);
	});

	await test.step('the marked screenshot goes with the words', async () => {
		await page.getByTestId('tl-type').click();
		await expect(page.locator('[data-testid="tl-field"] img.drawn')).toHaveCount(1);
		await page.getByTestId('tl-field').focus();
		await page.keyboard.press('Control+End');
		await page.keyboard.insertText(withMockMarker('Make this part brighter', 'chat_flow_capital'));
		await page.getByTestId('tl-send').click();
		await expect(page.getByTestId('tl-field')).toBeHidden({ timeout: 120_000 });
		await expect(page.locator('[data-testid="tl-ink"] path')).toHaveCount(0);
		await page.getByTestId('tl-open-chat').click();
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(2, { timeout: 30_000 });
		await expect(page.getByTestId('tl-msg-user').last()).toContainText('Make this part brighter');
		await shot(page, testInfo, 'drawing-sent');
	});
});

// contract-test: tooling
test('timeline input: hold the big button to dictate, the words wait in the field', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(6 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await installRealtimeTranscriptionMock(page, {
		liveDelta: 'buy milk and',
		transcript: 'buy milk and bred',
		correctedTranscript: 'Buy milk and bread'
	});
	await page.setViewportSize(LAPTOP);
	await loginToTestAccount(page);
	const field = page.getByTestId('tl-field');

	await test.step('without the microphone the page says so and the field stays usable', async () => {
		await openTimeline(page);
		await page.getByTestId('tl-mic').hover();
		await page.mouse.down();
		await expect(page.getByTestId('tl-toast')).toContainText('Dictation stopped', { timeout: 15_000 });
		await page.mouse.up();
		await expect(page.getByTestId('tl-dictate')).toHaveAttribute('aria-pressed', 'false');
		await field.focus();
		await page.keyboard.insertText('typed instead');
		await expect(field).toContainText('typed instead');
		await shot(page, testInfo, 'dictation-not-allowed');
	});

	await openTimelineFromStart(page);

	await test.step('holding listens and shows the live words', async () => {
		await page.getByTestId('tl-mic').hover();
		await page.mouse.down();
		await expect(field).toContainText('buy milk and', { timeout: 30_000 });
		await expect(page.getByTestId('tl-dictate')).toHaveAttribute('aria-pressed', 'true');
		await shot(page, testInfo, 'dictating');
	});

	await test.step('letting go leaves the corrected words in the field, unsent', async () => {
		const before = await cardIds(page);
		await page.mouse.up();
		await expect(field).toContainText('Buy milk and bread', { timeout: 30_000 });
		await expect(page.getByTestId('tl-dictate')).toHaveAttribute('aria-pressed', 'false');
		await expect(field).toBeVisible();
		expect(await cardIds(page)).toEqual(before);
		await shot(page, testInfo, 'dictated');
	});

	await openTimelineFromStart(page);
	const mic = page.getByTestId('tl-mic');
	/** Longer than the time after which holding starts to listen. */
	const longerThanAHold = (): Promise<void> => page.evaluate(() => new Promise<void>((done) => setTimeout(done, 700)));

	await test.step('a swipe on the microphone, quick or slow, and a cancelled touch start nothing', async () => {
		for (const [way, wait] of [[-60, false], [-60, true], [40, false], [40, true]] as const) {
			await mic.hover();
			await page.mouse.down();
			const box = await mic.boundingBox();
			if (!box) throw new Error('The microphone has no box');
			await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + way, { steps: 4 });
			if (wait) await longerThanAHold();
			await page.mouse.up();
			await longerThanAHold();
			await expect(field, `moved by ${way}, ${wait ? 'slowly' : 'quickly'}`).toHaveCount(0);
		}
		await mic.dispatchEvent('pointerdown', { button: 0, clientY: 700, bubbles: true });
		await mic.dispatchEvent('pointercancel', { button: 0, clientY: 700, bubbles: true });
		await longerThanAHold();
		await expect(field).toHaveCount(0);
		await expect(page.getByTestId('tl-toast')).toHaveCount(0);
	});

	await test.step('a tap listens hands-free until the microphone is tapped again', async () => {
		await mic.click();
		await expect(page.getByTestId('tl-dictate')).toHaveAttribute('aria-pressed', 'true');
		await expect(field).toContainText('buy milk and', { timeout: 30_000, ignoreCase: true });
		await longerThanAHold();
		await expect(page.getByTestId('tl-dictate'), 'still listening after letting go').toHaveAttribute('aria-pressed', 'true');
		await shot(page, testInfo, 'dictating-after-tap');
		await page.getByTestId('tl-dictate').click();
		await expect(field).toContainText('Buy milk and bread', { timeout: 30_000 });
		await expect(page.getByTestId('tl-dictate')).toHaveAttribute('aria-pressed', 'false');
	});
});

// contract-test: tooling
test('timeline card: move a chat to a project and report a bad answer', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	page.on('console', (message: { type(): string; text(): string }) => {
		if (message.type() === 'error') console.log(`[browser] ${message.text().slice(0, 300)}`);
	});
	await page.setViewportSize(LAPTOP);
	await loginToTestAccount(page);
	const project = naturalProjectName('Weekend trips');
	const projectId = await createProject(page, project);
	await openTimeline(page);
	await page.getByTestId('tl-type').click();
	await page.keyboard.insertText(withMockMarker('What is the capital of Germany?', 'chat_flow_capital'));
	await page.getByTestId('tl-send').click();
	await expect(page.getByTestId('tl-field')).toBeHidden({ timeout: 60_000 });
	await page.getByTestId('tl-card').last().click({ timeout: 30_000 });
	await page.getByTestId('tl-open-chat').click();
	await expect(page.getByTestId('tl-msg-bad')).toBeVisible({ timeout: 90_000 });

	await test.step('the chat moves into a real project', async () => {
		await page.getByTestId('tl-more').click();
		await page.getByTestId('tl-menu-move').click();
		const row = page.locator(`[data-testid="tl-move-project"][data-project-id="${projectId}"]`);
		await expect(row).toContainText(project);
		await shot(page, testInfo, 'move');
		// A sheet opened in the moment the confirmation appears: the line must not lie on the sheet.
		const nextSheet = page.evaluate(
			() =>
				new Promise<void>((done) => {
					const look = (): void => {
						if (!document.querySelector('[data-testid="tl-toast"]')) {
							requestAnimationFrame(look);
							return;
						}
						document.querySelector<HTMLElement>('[data-testid="tl-msg-bad"]')?.click();
						done();
					};
					look();
				})
		);
		await row.click();
		await nextSheet;
		await expect(page.getByTestId('tl-report-sheet').getByTestId('report-issue-form')).toBeVisible();
		const confirmation = page.getByTestId('tl-toast');
		await expect(confirmation, 'no line on top of an open sheet').toHaveCount(0);
		await shot(page, testInfo, 'sheet-without-line');
		await page.getByTestId('tl-report-close').click();
		await expect(confirmation, 'the line waited for the sheet to close').toContainText(project);
		await shot(page, testInfo, 'moved');
		await expect(confirmation, 'and goes after its time').toBeHidden({ timeout: 10_000 });
		await expect(page.getByTestId('tl-move-sheet')).toBeHidden();
		await page.getByTestId('tl-more').click();
		await page.getByTestId('tl-menu-move').click();
		await expect(row).toHaveAttribute('aria-pressed', 'true');
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('tl-move-sheet')).toBeHidden();
	});

	await test.step('a bad answer opens the report form and the report is sent', async () => {
		await page.getByTestId('tl-msg-bad').click();
		const sheet = page.getByTestId('tl-report-sheet');
		await expect(sheet.getByTestId('report-issue-form')).toBeVisible();
		await expect(sheet.getByTestId('report-issue-chat-included')).toBeVisible();
		await shot(page, testInfo, 'report');
		await sheet.getByTestId('report-issue-submit').click();
		await expect(sheet).toBeHidden({ timeout: 60_000 });
	});
});
