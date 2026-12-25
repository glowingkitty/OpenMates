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
const SIZES = [['phone', PHONE], ['tablet', { width: 820, height: 1180 }], ['laptop', LAPTOP]] as const;
/**
 * The answer as the assistant writes it after using a skill: the block of the search, a list of large
 * previews and a link to a place it found. None of these results is on the device.
 */
const ANSWER = [
	'```json\n{"type": "app_skill_use", "embed_id": "5b0c6a52-3f0e-4a55-9d0c-6f1f2f0f7a11"}\n```',
	'The [Golden Gate Bridge](wiki:Golden_Gate_Bridge) in the evening light, seen from the south. More on [its own page](https://www.example.org/bridge).',
	'- [!](embed:evening-view-k8D)\n- [!](embed:south-side-p2A)',
	'The light lasts ten minutes, best seen from [Baker Beach](embed:baker-beach-m4Q). Ships pass far below.'
].join('\n\n');
const PICTURE = path.resolve(__dirname, '../fixtures/golden_gate_bridge.jpg');

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	// The settled look; endless animations such as the glow never finish and do not count.
	await page.waitForFunction(() =>
		document
			.getAnimations()
			.every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().endTime === Infinity)
	);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot({ type: 'png' }), contentType: 'image/png' });
}

async function openTimeline(page: Page): Promise<void> {
	await page.goto('/dev/timeline?day=day');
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

/** An open chat is a normal chat: the question once, and neither pens nor the chat button. */
async function expectNormalChat(page: Page, words: string): Promise<void> {
	await expect(page.getByTestId('tl-chat')).toBeVisible();
	await expect(page.getByTestId('tl-msg-user').filter({ hasText: words }), 'the message stands there once').toHaveCount(1);
	for (const [name, view] of SIZES) {
		await page.setViewportSize(view);
		await expect(page.getByTestId('tl-pens'), `${name}: no pens in a chat`).toHaveCount(0);
		await expect(page.getByTestId('tl-open-chat'), `${name}: no chat button in a chat`).toHaveCount(0);
	}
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
		chatId = await seedPictureAnswer(helper, source, 'Bridge at sunset', ANSWER);
		await helper.close();
		await openTimeline(page);
		await page.locator(`[data-testid="tl-card"][data-card-id="${chatId}"]`).first().click({ timeout: 60_000 });
		await expect(page.getByTestId('tl-chat-picture')).toBeVisible({ timeout: 60_000 });
		await expect(page.getByTestId('tl-result'), 'a question with an answer opens its chat').toHaveCount(0);
	});

	await test.step('a normal chat: question, picture, the whole answer, its source', async () => {
		await expectNormalChat(page, 'Show me the bridge at sunset');
		const source = page.getByTestId('tl-source');
		await expect(source).toHaveText('example.org');
		await expect(source).toHaveAttribute('href', 'https://www.example.org/bridge');
		await expect(page.getByTestId('tl-msg-assistant')).toContainText('Ships pass far below');
		await expect(page.getByTestId('tl-msg-assistant').getByTestId('embed-preview'), 'neither the picture again nor a card of a skill').toHaveCount(0);
		await expect(page.getByTestId('tl-chat').getByTestId('embed-preview'), 'no card of a skill anywhere in the chat').toHaveCount(0);
		const words = page.getByTestId('tl-msg-assistant');
		await expect(words).toContainText('best seen from Baker Beach. Ships');
		await expect(words, 'nothing of the results is left in the words').not.toContainText(/embed|json|app_skill/i);
		await expect(words.locator('span[role="link"]:not([data-testid="wiki-inline-link"])'), 'no link to a result that is missing').toHaveCount(0);
		await expect(words.locator('li'), 'no empty list points').toHaveCount(0);
		// The app draws the blank line between two paragraphs as an empty one: exactly one, however much was taken out.
		await expect(words.locator('p'), 'two paragraphs with one blank line between them').toHaveText([/in the evening light/, /^\s*$/, /The light lasts ten minutes/]);
		for (const [name, view] of SIZES) {
			await page.setViewportSize(view);
			const box = async (id: string): Promise<{ x: number; y: number; width: number; height: number }> => {
				const found = await page.getByTestId(id).boundingBox();
				if (!found) throw new Error(`${id} has no size on ${name}`);
				return found;
			};
			await shot(page, testInfo, `chat-${name}`);
			const [question, picture, answer, link] = [await box('tl-msg-user'), await box('tl-chat-picture'), await box('tl-msg-assistant'), await box('tl-source')];
			expect(question.y + question.height, `${name}: question above the picture`).toBeLessThanOrEqual(picture.y);
			expect(picture.y + picture.height, `${name}: answer below the picture`).toBeLessThanOrEqual(answer.y + 1);
			expect(answer.y + answer.height, `${name}: source below the answer`).toBeLessThanOrEqual(link.y + 1);
			expect(link.height, `${name}: large enough to tap`).toBeGreaterThanOrEqual(44);
			expect(Math.abs(picture.width / picture.height - 1.62), `${name}: the picture keeps its shape`).toBeLessThan(0.02);
		}
		await page.emulateMedia({ colorScheme: 'dark' });
		await shot(page, testInfo, 'chat-laptop-dark');
		await page.setViewportSize(PHONE);
		await shot(page, testInfo, 'chat-phone-dark');
		await page.emulateMedia({ colorScheme: null });
		await page.setViewportSize(PHONE);
	});

	await test.step('an explained word opens its article and closes back to the chat', async () => {
		// The isolated stack cannot reach the encyclopedia, so only opening and closing is checked.
		await page.getByTestId('tl-msg-assistant').getByTestId('wiki-inline-link').click();
		const article = page.getByTestId('tl-article');
		await expect(article).toBeVisible();
		await expect(article).toContainText('Golden Gate Bridge');
		await shot(page, testInfo, 'article');
		await page.keyboard.press('Escape');
		await expect(article).toBeHidden();
		await expect(page.getByTestId('tl-chat')).toBeVisible();
	});

	await test.step('the picture opens large with the tools; back returns to the same place', async () => {
		const thread = page.getByTestId('tl-chat-thread');
		const top = (): Promise<number> => thread.evaluate((el: Element) => Math.round(el.scrollTop));
		// Low, so that the chat can be scrolled.
		await page.setViewportSize({ width: 390, height: 520 });
		// The bar shrinks while scrolling, so a place is read once it rests.
		const resting = async (): Promise<number> => {
			let last = -1;
			await expect
				.poll(async () => {
					const before = last;
					last = await top();
					return last === before;
				}, { intervals: [500] })
				.toBe(true);
			return last;
		};
		const start = await resting();
		await thread.hover();
		await page.mouse.wheel(0, 60);
		await expect.poll(top).toBeGreaterThan(start);
		const place = await resting();
		expect(Math.abs(place - start - 60), `a little scrolling stays a little: from ${start} to ${place}`).toBeLessThanOrEqual(8);
		// A tap during the glide is repeated by the test tool, which scrolls the chat itself each time.
		const glideEnds = (): Promise<unknown> =>
			page.waitForFunction(
				() =>
					!document.getAnimations().some((a) => {
						const effect = a.effect;
						return effect instanceof KeyframeEffect && !!effect.pseudoElement?.startsWith('::view-transition');
					})
			);
		for (const way of ['tl-back', 'tl-open-chat']) {
			await page.getByTestId('tl-chat-picture').click();
			await expect(page.locator('[data-testid="tl-result-holder"] img')).toBeVisible();
			await expect(page.getByTestId('tl-pens')).toBeVisible();
			await expect(page.getByTestId('tl-open-chat')).toBeVisible();
			await expect(page.getByTestId('tl-result'), 'only the picture stands here').not.toContainText('evening light');
			await page.getByTestId(way).click();
			await expect(page.getByTestId('tl-result')).toHaveCount(0);
			await expect(page.getByTestId('tl-chat')).toBeVisible();
			expect(await top(), `${way}: the place in the chat`).toBe(place);
			await glideEnds();
			expect(await resting(), `${way}: the place in the chat after the glide`).toBe(place);
		}
		await page.getByTestId('tl-chat-picture').click();
		for (const [name, view] of SIZES) {
			await page.setViewportSize(view);
			await expect(page.getByTestId('tl-pens'), `${name}: pens on the opened picture`).toBeVisible();
			await expect(page.getByTestId('tl-open-chat'), `${name}: chat button on the opened picture`).toBeVisible();
			await shot(page, testInfo, `picture-large-${name}`);
		}
		await page.setViewportSize(PHONE);
	});

	await test.step('holding the picture shows the halfway view, letting go closes it', async () => {
		await page.getByTestId('tl-result-holder').hover();
		await page.mouse.down();
		const halfway = page.getByTestId('tl-hold');
		await expect(halfway).toBeVisible();
		await expect(halfway).toContainText('Bridge at sunset');
		await expect(halfway.getByTestId('tl-hold-icon')).toBeVisible();
		const margins = (): Promise<number[]> =>
			halfway.getByTestId('tl-hold-picture').evaluate((el: Element) => {
				const own = el.getBoundingClientRect();
				const card = (el.parentElement as Element).getBoundingClientRect();
				return [own.left - card.left, card.right - own.right].map(Math.round);
			});
		// The finger stays down while the device and the look change, so it is one and the same view.
		for (const [device, size] of [['phone', PHONE], ['laptop', LAPTOP]] as const) {
			await page.setViewportSize(size);
			for (const look of ['light', 'dark'] as const) {
				await page.emulateMedia({ colorScheme: look });
				await expect.poll(() => page.getByTestId('tl-ready').evaluate((el: Element) => el.classList.contains('dark'))).toBe(look === 'dark');
				await expect.poll(margins, { message: `the same margin left and right, ${device} ${look}` }).toEqual([9, 9]);
				await shot(page, testInfo, `hold-${device}-${look}`);
				// For comparison only: a browser that does not draw the blur, with the drawn and a stronger veil.
				for (const veil of [72, 84]) {
					const style = await page.addStyleTag({
						content: `.hold .veil2 { -webkit-backdrop-filter: none !important; backdrop-filter: none !important; background: color-mix(in srgb, var(--bg) ${veil}%, transparent) !important; }`
					});
					await shot(page, testInfo, `hold-${device}-${look}-no-blur-${veil}`);
					await style.evaluate((el: Element) => el.remove());
				}
			}
		}
		await page.emulateMedia({ colorScheme: 'light' });
		await page.setViewportSize(PHONE);
		await page.mouse.up();
		await expect(halfway).toBeHidden();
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

	await test.step('the side arrows of the opened picture step to the neighbouring card', async () => {
		await page.setViewportSize(LAPTOP);
		await page.getByTestId('tl-chat-picture').click();
		await page.locator('[data-testid="tl-step-prev"], [data-testid="tl-step-next"]').first().click();
		await expect(page.getByTestId('tl-card-screen')).not.toHaveAttribute('data-card-id', chatId);
		await expect(page.getByTestId('tl-chat'), 'its neighbour is a question with an answer').toBeVisible();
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
