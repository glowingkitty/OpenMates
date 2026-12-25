/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed chat only, no sound is played or recorded
/**
 * The opened card of the timeline interface with a real signed-in account and the real stack
 * (answers come from the committed reply fixtures): start a chat by typing, open its card,
 * read the chat, send a follow-up, send a picture, answer a question on the question screen, and read the chats on a second device that never held them. Every state is also captured on phone and laptop, light and dark,
 * for the comparison with docs/design-concepts/timeline-2026-12/screens/.
 * On a phone, a page made for the answer is opened whole, and in the opened chat a table with few
 * rows stands in the middle of the picture above its answer.
 */
export {};
import type { Browser, Page, Route, TestInfo } from '@playwright/test';

const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { createIsolatedBrowserContext, declareTestState, loginToTestAccount } = require('../helpers/chat-test-helpers');
const { settled } = require('./helpers/settled');
const { storeFinishedChats } = require('./helpers/store-finished-chats');

const { email, password, otpKey } = getTestAccount();
const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 800 };
const SIZES = [['phone', PHONE], ['tablet', { width: 820, height: 1180 }], ['laptop', LAPTOP]] as const;
const freshDevice = declareTestState({
	auth: 'fresh login with the same test account',
	browserStorage: 'fresh',
	account: 'disposable isolated test account',
	chat: 'chats of this test, saved on the server',
	notifications: 'none',
	securityReminders: 'none'
});
const PICTURE = path.resolve(__dirname, '../fixtures/golden_gate_bridge.jpg');

/** One capture per device and theme; the theme follows the browser's setting like the app's. */
async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	const root = page.getByTestId('tl-ready');
	for (const [device, size] of [
		['phone', PHONE],
		['laptop', LAPTOP]
	] as const) {
		await page.setViewportSize(size);
		for (const dark of [false, true]) {
			await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
			await expect.poll(() => root.evaluate((el: Element) => el.classList.contains('dark'))).toBe(dark);
			// Finite animations only: the glow and other endless ones never finish.
			await page.waitForFunction(() =>
				document
					.getAnimations()
					.every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().endTime === Infinity)
			);
			await hideMarkers(page);
			await testInfo.attach(`${name}-${device}-${dark ? 'dark' : 'light'}.png`, {
				body: await page.screenshot({ type: 'png' }),
				contentType: 'image/png'
			});
		}
	}
	await page.emulateMedia({ colorScheme: 'light' });
}

/** The marker that picks the prepared answer is not part of what is looked at. */
async function hideMarkers(page: Page): Promise<void> {
	await page.getByTestId('tl-msg-user').evaluateAll((messages: Element[]) => {
		for (const message of messages) {
			const words = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
			while (words.nextNode()) words.currentNode.nodeValue = (words.currentNode.nodeValue ?? '').replace(/\s*<<<[^>]*>>>/g, '');
		}
	});
}

async function type(page: Page, words: string): Promise<void> {
	if (!(await page.getByTestId('tl-field').isVisible())) await page.getByTestId('tl-type').click();
	await expect(page.getByTestId('tl-field')).toBeFocused();
	await page.keyboard.insertText(words);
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

/** The newest message is not cut off by the text field or the buttons below the chat. */
async function expectLastMessageWhole(page: Page): Promise<void> {
	await expect
		.poll(
			() =>
				page.evaluate(() => {
					const last = [...document.querySelectorAll('[data-testid="tl-msg-user"], [data-testid="tl-msg-assistant"]')].at(-1);
					const bar = document.querySelector('[data-testid="tl-composer"], [data-testid="tl-type"]');
					if (!last || !bar) return null;
					const chat = document.querySelector('[data-testid="tl-chat"]')?.getBoundingClientRect();
					const limit = Math.min(bar.getBoundingClientRect().top, chat?.bottom ?? 0);
					return last.getBoundingClientRect().bottom <= limit + 1;
				}),
			{ message: 'the newest message ends above the input bar' }
		)
		.toBe(true);
}

/**
 * Waits until the server has the answer to the newest question of a chat. The sending browser hands a finished
 * answer over about half a second after its last word; before that no other device can have it.
 */
async function expectAnswerStored(page: Page, chatId: string): Promise<void> {
	const url = `${process.env.PLAYWRIGHT_TEST_API_URL}/v1/chats/${encodeURIComponent(chatId)}/messages/window?direction=latest&limit=1`;
	await expect
		.poll(
			async () => {
				const response = await page.request.get(url);
				if (!response.ok()) return `status ${response.status()}`;
				const row = (await response.json()).messages?.at(-1);
				return (typeof row === 'string' ? JSON.parse(row) : row)?.role;
			},
			{ timeout: 30_000, message: 'the finished answer is stored on the server' }
		)
		.toBe('assistant');
}

/** Sends what is in the field as a new chat and opens its card. */
async function sendAsNewChat(page: Page): Promise<string> {
	const ids = (): Promise<(string | null)[]> =>
		page
			.getByTestId('tl-card')
			.evaluateAll((els: Element[]) => els.map((el) => el.getAttribute('data-card-id')));
	const before = await ids();
	await page.getByTestId('tl-send').click();
	await expect(page.getByTestId('tl-field')).toBeHidden({ timeout: 30_000 });
	let id = '';
	await expect
		.poll(async () => (id = (await ids()).find((x) => x && !before.includes(x)) ?? ''), {
			timeout: 30_000,
			message: 'the new chat is a card on the timeline'
		})
		.not.toBe('');
	await page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`).first().click();
	await expect(page.getByTestId('tl-card-screen')).toBeVisible();
	return id;
}

/**
 * Lets the settings sync that follows every page load land exactly while a message is checked
 * for personal data, for the next `times` checks: the moment at which the send path refuses.
 */
async function syncSettingsDuringChecks(page: Page, on: boolean): Promise<void> {
	await page.evaluate((arriving: boolean) => {
		let last: { step?: string } | undefined;
		Object.defineProperty(window, '__openmatesLastSendDebug', {
			configurable: true,
			get: () => last,
			set: (value: { step?: string }) => {
				last = value;
				if (!arriving || value.step !== 'pii_detection_started') return;
				window.dispatchEvent(new CustomEvent('appSettingsMemoriesSyncReady', { detail: {} }));
			}
		});
	}, on);
}

/** Typed words go on in the one conversation; a second card needs a new conversation. */
async function forgetConversation(page: Page): Promise<boolean> {
	return page.evaluate(() => {
		const keys = Object.keys(localStorage).filter((k) => k.startsWith('openmates.timeline.conversation.chat.'));
		for (const key of keys) localStorage.removeItem(key);
		return keys.length > 0;
	});
}

/** Starts a chat from the timeline and opens its card. */
async function startChat(page: Page, words: string): Promise<string> {
	if (await forgetConversation(page)) {
		await page.goto('/dev/timeline');
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
	}
	await type(page, words);
	return sendAsNewChat(page);
}

// contract-test: tooling
test('timeline card: open, read, follow up, attach, answer a question', async (
	{ page, browser }: { page: Page; browser: Browser },
	testInfo: TestInfo
) => {
	test.setTimeout(12 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const pageErrors: string[] = [];
	page.on('pageerror', (error: Error) => pageErrors.push(error.message.slice(0, 300)));
	page.on('console', (message: { type(): string; text(): string }) => {
		if (message.type() === 'error') console.log(`[browser] ${message.text().slice(0, 300)}`);
	});

	await page.setViewportSize(LAPTOP);
	await page.emulateMedia({ colorScheme: 'light' });
	await loginToTestAccount(page);
	await page.goto('/dev/timeline');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });

	let capital = '';
	let weekend = '';
	await test.step('typing starts a chat; its card opens the chat with the answer', async () => {
		capital = await startChat(page, withMockMarker('What is the capital of Germany?', 'chat_flow_capital'));
		await expect(page.getByTestId('tl-msg-assistant')).toContainText('Berlin', { timeout: 90_000 });
		await expectNormalChat(page, 'What is the capital of Germany?');
		await capture(page, testInfo, 'chat-words');
	});

	await test.step('the answer is stored: it is still there after a reload', async () => {
		await page.setViewportSize(LAPTOP);
		await page.reload();
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
		if (!(await page.getByTestId('tl-card-screen').isVisible())) {
			await page.locator(`[data-testid="tl-card"][data-card-id="${capital}"]`).first().click();
		}
		await expect(page.getByTestId('tl-msg-assistant')).toContainText('Berlin', { timeout: 30_000 });
	});

	await test.step('answers stay readable when only the timeline is dark, as in the evening', async () => {
		await page.goto(`/dev/timeline?card=${capital}&mode=chat&theme=dark`);
		const words = page.getByTestId('tl-msg-assistant').getByText('Berlin').first();
		await expect(words).toBeVisible({ timeout: 60_000 });
		await expect(page.locator('html')).not.toHaveAttribute('data-theme', 'dark');
		const brightness = await page
			.getByTestId('tl-msg-assistant')
			.locator('p')
			.first()
			.evaluate((el: Element) => {
				const [r, g, b] = (getComputedStyle(el).color.match(/[\d.]+/g) ?? []).map(Number);
				return (r + g + b) / 3;
			});
		expect(brightness, 'light words on the dark background').toBeGreaterThan(180);
		await page.goto(`/dev/timeline?card=${capital}`);
		// The address asks for a result; this chat has only words, so it is the chat.
		await expect(page.getByTestId('tl-msg-assistant')).toContainText('Berlin', { timeout: 60_000 });
		await expect(page.getByTestId('tl-result')).toHaveCount(0);
	});

	await test.step('the chat shows both sides and takes a follow-up', async () => {
		await page.setViewportSize(LAPTOP);
		await expectNormalChat(page, 'What is the capital of Germany?');
		await page.setViewportSize(LAPTOP);
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(1);
		await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(1);
		await type(page, withMockMarker('And of Japan?', 'follow_up_suggestions'));
		await expectLastMessageWhole(page);
		await capture(page, testInfo, 'typing-in-chat');
		await page.getByTestId('tl-send').click();
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(2, { timeout: 30_000 });
		await expect(page.getByTestId('tl-field')).toBeHidden({ timeout: 30_000 });
		await expect(page.getByTestId('tl-toast'), 'in the chat no note covers the words').toHaveCount(0);
		await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(2, { timeout: 90_000 });
		await expect(page.getByTestId('tl-field')).toBeHidden();
		await expectLastMessageWhole(page);
		await capture(page, testInfo, 'chat');
		// The captures changed the window size several times; the newest words stay in view.
		await expectLastMessageWhole(page);
	});

	await test.step('sharing makes an encrypted link and can be stopped', async () => {
		await page.setViewportSize(LAPTOP);
		await expect(page.getByTestId('tl-msg-share'), 'the newest answer can be shared').toHaveCount(1);
		await page.getByTestId('tl-more').click();
		const menuBox = await page.getByTestId('tl-card-menu').boundingBox();
		expect(menuBox?.x ?? 0, 'the menu opens under its button on the right').toBeGreaterThan(LAPTOP.width / 2);
		await capture(page, testInfo, 'chat-menu');
		await page.getByTestId('tl-menu-share').click();
		const sheet = page.getByTestId('tl-share-sheet');
		await expect(sheet).toBeVisible();
		await capture(page, testInfo, 'share');
		await sheet.getByTestId('share-generate-link').click();
		await expect(sheet.getByTestId('share-copy-link')).toBeVisible({ timeout: 30_000 });
		await sheet.getByTestId('chat-settings-share-show-url').click();
		await expect(sheet.getByTestId('chat-settings-share-url')).toContainText('#');
		await sheet.getByTestId('chat-settings-share-stop').click();
		await expect(sheet.getByTestId('share-generate-link')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(sheet).toBeHidden();
		await expect(page.getByTestId('tl-chat'), 'Escape closes only the sheet').toBeVisible();
	});

	await test.step('a picture is sent with the words, through the encrypted upload', async () => {
		await page.setViewportSize(LAPTOP);
		await page.getByTestId('tl-type').click();
		await expect(page.getByTestId('tl-field'), 'sent words do not come back').toHaveText('');
		await page.getByTestId('tl-model').click();
		await expect(page.getByTestId('tl-model-menu')).toBeVisible();
		await capture(page, testInfo, 'model-menu');
		await page.getByTestId('tl-model').click();
		await page.getByTestId('tl-field-plus').click();
		await expect(page.getByTestId('tl-plus-menu')).toBeVisible();
		const photo = page.getByTestId('tl-plus-photo');
		const [entry, icon] = await Promise.all([photo.boundingBox(), photo.locator('span').boundingBox()]);
		expect((entry?.height ?? 0) - (icon?.height ?? 0), 'the label stands under its icon').toBeGreaterThan(15);
		await capture(page, testInfo, 'plus-menu');
		await page.getByTestId('tl-plus-menu').locator('input[type="file"]').first().setInputFiles(PICTURE);
		await expect(page.locator('[data-testid="tl-field"] img')).toBeVisible();
		await page.getByTestId('tl-field').focus();
		await page.keyboard.press('Control+End');
		await type(page, withMockMarker('What is on this picture?', 'chat_flow_capital'));
		await page.getByTestId('tl-send').click();
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(3, { timeout: 120_000 });
		await expect(page.getByTestId('tl-field')).toBeHidden({ timeout: 60_000 });
		const sent = page.getByTestId('tl-msg-user').last();
		const picture = sent.getByTestId('tl-msg-picture');
		await expect(picture.locator('img')).toBeVisible({ timeout: 60_000 });
		await expect(sent.getByTestId('embed-preview'), 'nothing of the old card around it').toHaveCount(0);
		await expect(picture.locator('button, svg'), 'nothing on the picture').toHaveCount(0);
		const [bubble, inside] = await Promise.all([sent.boundingBox(), picture.boundingBox()]);
		expect((bubble?.width ?? 0) - (inside?.width ?? 0), 'the bubble is as wide as its picture').toBeLessThanOrEqual(24);
		await capture(page, testInfo, 'chat-picture');
		await picture.click();
		await expect(page.locator('[data-testid="tl-result-holder"] img')).toBeVisible();
		await expect
			.poll(() => page.locator('[data-testid="tl-result-holder"] img').evaluate((el: Element) => (el as HTMLImageElement).naturalWidth), { message: 'the large picture is really drawn' })
			.toBeGreaterThan(0);
		await expect(page.getByTestId('tl-pens'), 'the tools are on the opened picture').toBeVisible();
		await capture(page, testInfo, 'sent-picture-large');
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-result')).toHaveCount(0);
		await expect(page.getByTestId('tl-chat')).toBeVisible();
	});

	await test.step('back leads to the timeline; unsent words wait in their own card', async () => {
		const field = page.getByTestId('tl-field');
		await type(page, 'Not finished yet');
		// The field stays open while the card closes.
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-card-screen')).toBeHidden();
		await expect(field, 'the timeline does not get the words of a card').toHaveText('');
		await expect(field, 'the open field keeps the cursor').toBeFocused();
		await page.keyboard.press('Escape');
		await expect(field).toBeHidden();
		await page.locator(`[data-testid="tl-card"][data-card-id="${capital}"]`).first().click();
		await expect(page.getByTestId('tl-chat')).toBeVisible();
		await page.getByTestId('tl-type').click();
		await expect(field, 'the words are still in their card').toHaveText('Not finished yet');
		await page.keyboard.press('ControlOrMeta+a');
		await page.keyboard.press('Delete');
		await page.keyboard.press('Escape');
		await expect(field).toBeHidden();
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-card-screen')).toBeHidden();
	});

	await test.step('a question fills the screen and a choice answers it', async () => {
		await page.setViewportSize(LAPTOP);
		const quiz = await startChat(page, withMockMarker('Quiz me on Python slicing', 'interactive_questions_quiz'));
		await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(1, { timeout: 90_000 });
		await expect(page.getByTestId('tl-chat-working')).toBeHidden({ timeout: 60_000 });
		await expectAnswerStored(page, quiz);
		await page.goto(`/dev/timeline?card=${quiz}`);
		await page.setViewportSize(LAPTOP);
		await expect(page.getByTestId('tl-question')).toBeVisible({ timeout: 90_000 });
		await capture(page, testInfo, 'question');
		const [heading, choice] = await Promise.all([
			page.getByTestId('tl-question').getByRole('heading').boundingBox(),
			page.getByTestId('tl-choice').last().boundingBox()
		]);
		if (!heading || !choice) throw new Error('The question has no size on screen');
		const right = LAPTOP.width - choice.x - choice.width;
		expect(Math.abs(heading.x - right), 'the question stands in the middle of a laptop').toBeLessThanOrEqual(2);
		await page.getByTestId('tl-choice').first().click();
		await expect(page.getByTestId('tl-chat')).toBeVisible({ timeout: 30_000 });
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(2, { timeout: 30_000 });
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-card-screen')).toBeHidden();
	});

	await test.step('a chat opened while it is being answered says so', async () => {
		// Leaving the card and coming back: the start of the answer was announced before.
		await forgetConversation(page);
		await page.goto('/dev/timeline');
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
		// Settings that keep arriving let no check finish, so the message is refused in the end.
		await syncSettingsDuringChecks(page, true);
		// This prepared answer waits 15 seconds before its first word.
		await type(page, withMockMarker('Plan a quiet weekend by the sea', 'chat_interrupt_followup'));
		await page.getByTestId('tl-send').click();
		await expect(page.getByTestId('tl-not-sent'), 'a message that did not go out says so').toHaveText('Not sent yet. Tap to try again.', { timeout: 60_000 });
		await expect(page.getByTestId('tl-field')).toContainText('Plan a quiet weekend by the sea');
		await capture(page, testInfo, 'not-sent');
		await syncSettingsDuringChecks(page, false);
		const id = (weekend = await sendAsNewChat(page));
		const working = page.getByTestId('tl-chat-working');
		await expect(working).toBeVisible({ timeout: 10_000 });
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-card-screen')).toBeHidden();
		await page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`).first().click();
		await expect(page.getByTestId('tl-msg-assistant'), 'still before the first word').toHaveCount(0);
		await expect(working).toBeVisible({ timeout: 5_000 });
		await expectNormalChat(page, 'Plan a quiet weekend by the sea');
		await expect(page.getByTestId('tl-chat-picture'), 'no picture while the first answer is worked on').toHaveCount(0);
		await capture(page, testInfo, 'chat-waiting');
		await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(1, { timeout: 90_000 });
		await expect(working, 'the line goes when the answer is complete').toBeHidden({ timeout: 60_000 });
		await expectAnswerStored(page, id);
	});

	await test.step('the opened address can show the menus', async () => {
		await page.goto(`/dev/timeline?card=${capital}&more=1`);
		await expect(page.getByTestId('tl-card-menu')).toBeVisible({ timeout: 60_000 });
		await capture(page, testInfo, 'result-menu');
		await page.goto('/dev/timeline?plus=1');
		await expect(page.getByTestId('tl-plus-menu')).toBeVisible({ timeout: 60_000 });
		await page.goto('/dev/timeline?models=1');
		await expect(page.getByTestId('tl-model-menu')).toBeVisible({ timeout: 60_000 });
	});

	await test.step('a device that never held a chat gets its messages, by tapping the card and by address', async () => {
		const other = await createIsolatedBrowserContext(browser, freshDevice, { viewport: LAPTOP });
		try {
			const reader: Page = await other.newPage();
			await loginToTestAccount(reader);
			const asked: string[] = [];
			// The real server answers, one message at a time, so these short chats have earlier messages to load.
			await reader.route('**/messages/window?*', async (route: Route) => {
				const url = new URL(route.request().url());
				asked.push(url.searchParams.get('direction') ?? '');
				url.searchParams.set('limit', '1');
				await route.continue({ url: url.toString() });
			});
			// Reading back to the first message, as with the wheel, until nothing earlier is left.
			const readBackTo = (questions: number): Promise<void> =>
				expect
					.poll(
						async () => {
							await reader.getByTestId('tl-chat-thread').hover();
							await reader.mouse.wheel(0, 300);
							await reader.mouse.wheel(0, -3000);
							return reader.getByTestId('tl-msg-user').count();
						},
						{ timeout: 60_000, message: 'the earlier messages come on scrolling up' }
					)
					.toBe(questions);
			await reader.goto('/dev/timeline');
			await reader.locator(`[data-testid="tl-card"][data-card-id="${weekend}"]`).first().click({ timeout: 60_000 });
			await expect(reader.getByTestId('tl-msg-assistant'), 'by tapping the card').toHaveCount(1, { timeout: 60_000 });
			// The answer is taller than the screen, so its question comes on scrolling up.
			await readBackTo(1);
			await expect(reader.getByTestId('tl-msg-user')).toContainText('Plan a quiet weekend by the sea');
			console.log(`[timeline-card] asked after the tap: ${asked.join()}`);
			await reader.goto(`/dev/timeline?card=${capital}&mode=chat`);
			await expect(reader.getByTestId('tl-msg-assistant').last(), 'by address').toBeVisible({ timeout: 60_000 });
			await readBackTo(3);
			await expect(reader.getByTestId('tl-msg-user').first()).toContainText('capital of Germany');
			console.log(`[timeline-card] asked in total: ${asked.join()}`);
			expect(asked, 'the newest messages came from the server').toContain('latest');
			expect(asked, 'earlier messages came from the server').toContain('before');
			await capture(reader, testInfo, 'other-device');
		} finally {
			await other.close();
		}
	});

	expect(pageErrors).toEqual([]);
});

/** A page as an answer brings it: laid out for a wide screen, its last line near the lower edge. */
const MADE_PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#e3ecdf;color:#1f2b21;font-family:sans-serif}
main{height:625px;padding:56px;box-sizing:border-box}b{display:block;font-size:190px;line-height:1;color:#2d6a3e}p{font-size:44px;margin:0}</style></head>
<body><main><p>Eiffel Tower</p><b>330 m</b><p>Paris, France</p></main></body></html>`;

const SMALL_TABLE = `Both trains leave from the main station:

| Train | Leaves | Arrives |
|---|---|---|
| ICE 501 | 08:05 | 12:10 |
| RE 7 | 09:20 | 15:45 |

The first one is faster.`;

// contract-test: tooling
test('timeline card on a phone: a made page is opened whole, a small table stands in the middle above its answer', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(6 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const pageErrors: string[] = [];
	page.on('pageerror', (error: Error) => pageErrors.push(error.message.slice(0, 300)));
	await page.setViewportSize(LAPTOP);
	await page.emulateMedia({ colorScheme: 'light' });
	await loginToTestAccount(page);
	await page.goto('/dev/timeline');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });

	const [made, code, trains]: string[] = Array.from({ length: 3 }, () => randomUUID());
	const at = Math.floor(Date.now() / 1000) - 20;
	await storeFinishedChats(page, [
		{
			id: made, title: 'Height of the Eiffel Tower', question: 'How tall is the Eiffel Tower?', icon: 'landmark', category: 'general_knowledge', at,
			answer: `${'```'}json\n${JSON.stringify({ type: 'code', embed_id: code })}\n${'```'}\n\nThe Eiffel Tower is 330 metres tall.`,
			embeds: [{ id: code, type: 'code', appId: 'code', skillId: 'code',
				content: { type: 'code', app_id: 'code', skill_id: 'code', language: 'html', code: MADE_PAGE, filename: 'answer.html', status: 'finished' } }]
		},
		{
			id: trains, title: 'Two trains to the coast', question: 'Which train is faster?', icon: 'train', category: 'general_knowledge', at: at + 5,
			answer: SMALL_TABLE, embeds: []
		}
	]);
	await page.setViewportSize(PHONE);
	const shoot = async (name: string): Promise<void> => {
		await settled(page);
		await testInfo.attach(`${name}.png`, { body: await page.screenshot({ type: 'png' }), contentType: 'image/png' });
	};

	await test.step('the made page is whole', async () => {
		await page.goto(`/dev/timeline?card=${made}`);
		const place = page.getByTestId('tl-result-page');
		await expect(place).toBeVisible({ timeout: 60_000 });
		// The page runs in a frame of its own inside the guarded one.
		const inside = place.frameLocator('iframe').frameLocator('iframe');
		const last = inside.getByText('Paris, France');
		await expect(last).toBeVisible({ timeout: 30_000 });
		await shoot('made-page-phone-light');
		const box = await place.boundingBox();
		const words = await last.boundingBox();
		const height = await inside.getByText('330 m', { exact: true }).boundingBox();
		if (!box || !words || !height) throw new Error('the page or its place has no size');
		expect(words.y + words.height, 'the last line of the page is in its place').toBeLessThanOrEqual(box.y + box.height);
		expect(height.x + height.width, 'the page is not wider than its place').toBeLessThanOrEqual(box.x + box.width + 1);
		expect(words.y + words.height, 'the page fills its place').toBeGreaterThan(box.y + box.height / 2);
	});

	await test.step('the small table is in the middle of the picture above its answer', async () => {
		await page.goto(`/dev/timeline?card=${trains}&mode=chat`);
		const place = page.getByTestId('tl-chat-picture');
		await expect(place).toHaveAttribute('data-made', 'drawn', { timeout: 60_000 });
		const table = place.getByTestId('tl-drawn').last();
		await expect(table).toHaveAttribute('data-layout', 'table');
		await place.scrollIntoViewIfNeeded();
		await shoot('small-table-phone-light');
		const room = await table.evaluate((drawn: Element) => {
			const rows = [...drawn.querySelectorAll('.dp-row')].map((row) => row.getBoundingClientRect()).filter((row) => row.height > 0);
			const all = drawn.getBoundingClientRect();
			return { rows: rows.length, above: rows[0].top - all.top, below: all.bottom - rows[rows.length - 1].bottom };
		});
		expect(room.rows, 'the headings and both trains').toBe(3);
		expect(Math.abs(room.below - room.above), `as much room below as above: ${JSON.stringify(room)}`).toBeLessThanOrEqual(2);
	});

	expect(pageErrors).toEqual([]);
});
