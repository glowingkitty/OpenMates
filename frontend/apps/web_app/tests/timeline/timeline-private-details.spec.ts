/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed messages only, no sound is played or recorded
/**
 * Private details are marked in the words while they are typed, one quiet line says how many the
 * AI will not see, and one tap sends. The check is the real one with its on-device model.
 * Everything the page sends is read, so "has not left the device" is said of the whole connection.
 * The answers are prepared ones (committed fixtures); no inference runs.
 */
export {};
import type { Browser, Locator, Page, TestInfo, WebSocket } from '@playwright/test';
import type { Device } from './helpers/webkit-devices';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { keepNotes, sendWhileSilent, silentModel, takeNotes } = require('./helpers/private-check-notes');
const { settled } = require('./helpers/settled');
const { IPHONE, IPAD, launchWebkit, signedInDevice } = require('./helpers/webkit-devices');

const { email, password, otpKey } = getTestAccount();
const START = 'Please write to';
const NAME = 'Jana Wolff';
const MAIL = 'jana.wolff@example.org';
const NUMBER = '+49 151 23456789';
const WORDS = `${START} ${NAME}, ${MAIL} or ${NUMBER} about the garden.`;
/** Remembering a name is saved in the account, so the second test needs another one. */
const OTHER_NAME = 'Lena Brandt';
const OTHER_WORDS = WORDS.replace(NAME, OTHER_NAME);
const PHONE = { width: 390, height: 844 };
const SIZES = [['phone', PHONE], ['tablet', { width: 820, height: 1180 }], ['laptop', { width: 1280, height: 800 }]] as const;
/** The first check loads the model. */
const CHECKED_MS = 90_000;

test.describe.configure({ retries: 0 });

/** Every frame of the page that holds words of the message in the clear. */
function recordSent(page: Page): string[] {
	const sent: string[] = [];
	page.on('websocket', (socket: WebSocket) =>
		socket.on('framesent', ({ payload }: { payload: string | Buffer }) => {
			const words = payload.toString();
			if ([START, 'Jana', 'Wolff', MAIL, NUMBER].some((part) => words.includes(part))) sent.push(words);
		})
	);
	return sent;
}
const withWords = (sent: string[], words: string): string[] => sent.filter((frame) => frame.includes(words));

const field = (page: Page): Locator => page.getByTestId('tl-field');
const line = (page: Page): Locator => page.getByTestId('tl-private-line');
const menu = (page: Page): Locator => page.getByTestId('tl-private-menu');
const mark = (page: Page, kind: string): Locator => page.locator(`[data-testid="tl-private-mark"][data-kind="${kind}"]`);

async function write(page: Page, words: string): Promise<void> {
	if (!(await field(page).isVisible())) await page.getByTestId('tl-type').click({ timeout: 60_000 });
	await expect(field(page)).toBeFocused();
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.insertText(words);
	await expect(field(page)).toContainText(START);
}

/** Taps the marked words; the ground behind them takes no taps itself. */
async function tap(page: Page, kind: string, touch = false): Promise<void> {
	const box = await mark(page, kind).first().boundingBox();
	if (!box) throw new Error(`no mark of kind ${kind}`);
	const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
	if (touch) await page.touchscreen.tap(x, y);
	else await page.mouse.click(x, y);
	await expect(menu(page)).toBeVisible();
}

async function menuAbove(page: Page, kind: string): Promise<void> {
	const [at, word] = [await menu(page).boundingBox(), await mark(page, kind).first().boundingBox()];
	if (!at || !word) throw new Error('the menu or the word is not there');
	expect(at.y + at.height, 'the menu does not cover the word').toBeLessThanOrEqual(word.y);
	expect(word.y - at.y - at.height, 'it is directly above it').toBeLessThan(16);
	expect(at.x, 'it stays on the screen').toBeGreaterThanOrEqual(0);
	expect(at.x + at.width, 'it stays on the screen').toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
	expect(at.y, 'it stays on the screen').toBeGreaterThanOrEqual(0);
}

async function picture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

async function pictures(page: Page, testInfo: TestInfo, name: string, still: () => Promise<void>): Promise<void> {
	for (const [device, size] of SIZES) {
		await page.setViewportSize(size);
		for (const look of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme: look });
			await expect.poll(() => page.getByTestId('tl-ready').evaluate((el: Element) => el.classList.contains('dark'))).toBe(look === 'dark');
			await still();
			await picture(page, testInfo, `${name}-${device}-${look}`);
		}
	}
	await page.emulateMedia({ colorScheme: 'light' });
	await page.setViewportSize(PHONE);
}

/** With the field open: the private name beside a famous one is marked, a famous name alone is not. */
async function famousName(page: Page, testInfo: TestInfo, name: string, pictures = ''): Promise<void> {
	const both = `${name} asks about Albert Einstein`;
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.insertText(both);
	await expect(field(page)).toHaveText(both);
	// The one mark shows that the check has finished with these very words.
	await expect(line(page)).toHaveText('1 private detail hidden from the AI', { timeout: CHECKED_MS });
	await expect(mark(page, 'name')).toHaveCount(1);
	const [marked, words] = [await mark(page, 'name').boundingBox(), await field(page).boundingBox()];
	expect(marked && words && marked.x - words.x, 'the mark is on the private name, the first in the field').toBeLessThan(40);
	await picture(page, testInfo, `${pictures}famous-and-private-name`);
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.insertText('When was Albert Einstein born?');
	await expect(field(page)).toHaveText('When was Albert Einstein born?');
	await expect(line(page)).toHaveCount(0);
	await picture(page, testInfo, `${pictures}famous-name`);
}

/** One tap on send, and the field gives the words up: they went out. */
async function sendAtOnce(page: Page): Promise<void> {
	await page.getByTestId('tl-send').click();
	await expect
		.poll(async () => (await field(page).count()) === 0 || !(await field(page).innerText()).includes(START), { timeout: CHECKED_MS })
		.toBe(true);
	await expect(page.getByTestId('tl-not-sent')).toHaveCount(0);
}

const cardIds = (page: Page): Promise<(string | null)[]> =>
	page.getByTestId('tl-card').evaluateAll((cards: Element[]) => cards.map((card) => card.getAttribute('data-card-id')));

/** The card that was not there before the message was sent. */
async function openNewCard(page: Page, before: (string | null)[]): Promise<void> {
	let id = '';
	await expect
		.poll(async () => (id = (await cardIds(page)).find((x) => x && !before.includes(x)) ?? ''), { timeout: 30_000 })
		.not.toBe('');
	await page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`).first().click();
	await expect(page.getByTestId('tl-chat')).toBeVisible();
}

// contract-test: supporting surface=gui.web assertions=pii.composer.timeline-quiet-marks
test('timeline: private details are marked while typing, and one tap sends without them', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(12 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize(PHONE);
	const sent = recordSent(page);
	let before: (string | null)[] = [];
	await loginToTestAccount(page);
	await installE2EServerContentOverrideGate(page, 'timeline-private-details');

	await test.step('sent before the marks could be there: hidden all the same, with one tap', async () => {
		await page.goto('/dev/timeline?day=day');
		await write(page, withMockMarker(WORDS, 'chat_flow_capital', 'instant'));
		before = await cardIds(page);
		await sendAtOnce(page);
		await expect.poll(() => withWords(sent, START).length, { timeout: 60_000 }).toBeGreaterThan(0);
		for (const part of ['Jana', 'Wolff', MAIL, NUMBER]) expect(withWords(sent, part), 'has not left the device').toEqual([]);
	});

	await test.step('the sent bubble keeps the marks, and they only tell', async () => {
		await openNewCard(page, before);
		const bubble = page.getByTestId('tl-msg-user').filter({ hasText: START });
		const marks = bubble.locator('[data-pii-type]');
		const kept = [NAME, MAIL, NUMBER];
		await expect(marks, 'the words themselves, not what the AI got instead').toHaveText(kept);
		await expect(bubble).not.toContainText('_1');
		await expect(bubble.getByRole('button'), 'nothing to press').toHaveCount(0);
		const look = await marks.first().evaluate((el: Element) => {
			const { backgroundColor, cursor } = getComputedStyle(el);
			return { backgroundColor, cursor };
		});
		expect(look.backgroundColor, 'the ground as drawn').toBe('rgb(255, 233, 166)');
		expect(look.cursor).not.toBe('pointer');
		await marks.first().click();
		await expect(marks, 'a press changes nothing').toHaveText(kept);
		await expect(menu(page)).toHaveCount(0);
		await pictures(page, testInfo, 'sent-bubble', () => expect(marks.first()).toBeVisible());
		await page.goto('/dev/timeline?day=day');
	});

	await test.step('nothing found: no line; found: marks and one line', async () => {
		await write(page, `${START} the garden team.`);
		await expect(line(page)).toHaveCount(0);
		await write(page, WORDS);
		await expect(line(page)).toHaveText('3 private details hidden from the AI', { timeout: CHECKED_MS });
		for (const kind of ['name', 'address', 'number']) await expect(mark(page, kind).first()).toBeVisible();
		await pictures(page, testInfo, 'marks', () => expect(line(page)).toBeVisible());
	});

	await test.step('a famous name is not marked, a private one is', async () => {
		await famousName(page, testInfo, NAME);
		await write(page, WORDS);
		await expect(line(page)).toHaveText('3 private details hidden from the AI', { timeout: CHECKED_MS });
	});

	await test.step('the menu stands above the word and shares it this time', async () => {
		await tap(page, 'name');
		await expect(menu(page).getByRole('menuitem')).toHaveText(['Share this time', 'Never hide this name']);
		await menuAbove(page, 'name');
		await picture(page, testInfo, 'menu-phone-light');
		await page.keyboard.press('Escape');
		await expect(menu(page)).toHaveCount(0);
		await expect(field(page), 'only the menu closes').toBeVisible();
		await tap(page, 'name');
		await page.getByTestId('tl-private-share').click();
		await expect(line(page)).toHaveText('2 private details hidden from the AI');
		await expect(mark(page, 'name')).toHaveCount(0);
	});

	await test.step('the shared name goes as written, the rest stays hidden', async () => {
		sent.length = 0;
		await field(page).click();
		await page.keyboard.press('ControlOrMeta+End');
		await page.keyboard.insertText(` ${withMockMarker('', 'chat_flow_capital', 'instant').trim()}`);
		await expect(mark(page, 'name'), 'writing on keeps the choice').toHaveCount(0);
		await sendAtOnce(page);
		await expect.poll(() => withWords(sent, `${START} ${NAME}`).length, { timeout: 60_000 }).toBeGreaterThan(0);
		for (const part of [MAIL, NUMBER]) expect(withWords(sent, part), 'has not left the device').toEqual([]);
	});

	await test.step('the next message hides the name again, until it is never to be hidden', async () => {
		await write(page, WORDS);
		await expect(line(page)).toHaveText('3 private details hidden from the AI', { timeout: CHECKED_MS });
		await tap(page, 'name');
		await page.getByTestId('tl-private-never').click();
		await expect(line(page)).toHaveText('2 private details hidden from the AI');
		await write(page, `${START} nobody.`);
		await write(page, WORDS);
		await expect(line(page)).toHaveText('2 private details hidden from the AI', { timeout: CHECKED_MS });
		await expect(mark(page, 'name')).toHaveCount(0);
	});
});

/** The marks and the menu on one device; when the marks stay away, the result says what the page did instead. */
async function onDevice(browser: Browser, device: Device, testInfo: TestInfo, prefix: string): Promise<void> {
	const { context, page } = await signedInDevice(browser, device);
	const notes = takeNotes(page);
	await installE2EServerContentOverrideGate(page, 'timeline-private-details');
	await page.goto(`${process.env.PLAYWRIGHT_TEST_BASE_URL || ''}/dev/timeline?day=day&theme=light`);
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await write(page, OTHER_WORDS);
	try {
		await expect(line(page)).toHaveText('3 private details hidden from the AI', { timeout: CHECKED_MS });
	} catch (error) {
		await keepNotes(page, testInfo, `${prefix}${device.name}`, notes);
		throw error;
	}
	await tap(page, 'number', true);
	await expect(menu(page).getByRole('menuitem')).toHaveText(['Share this time', 'Never hide this number']);
	await menuAbove(page, 'number');
	await picture(page, testInfo, `${prefix}${device.name}`);
	if (device === IPHONE) {
		await page.keyboard.press('Escape');
		await expect(menu(page)).toHaveCount(0);
		await famousName(page, testInfo, OTHER_NAME, prefix);
	}
	await context.close();
}

// contract-test: supporting surface=gui.web assertions=pii.composer.timeline-quiet-marks,pii.web.local-bounded-inference
test('timeline: with a name model that never answers, the message does not go out', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(10 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize(PHONE);
	await silentModel(page);
	const notes = takeNotes(page);
	await loginToTestAccount(page);
	await installE2EServerContentOverrideGate(page, 'timeline-private-details');
	await page.goto('/dev/timeline?day=day');
	await write(page, OTHER_WORDS);
	// Mail address and number are found without the model; the name is not.
	await expect(mark(page, 'number').first()).toBeVisible({ timeout: CHECKED_MS });
	await expect(mark(page, 'name')).toHaveCount(0);
	await expect(line(page), 'no number of hidden details while names can be missing').toHaveCount(0, { timeout: CHECKED_MS });
	await picture(page, testInfo, 'silent-model-field');
	await sendWhileSilent(page, testInfo, 'silent-model', notes, START, [...OTHER_NAME.split(' '), MAIL, NUMBER]);
	await expect(field(page), 'the words stay in the field').toContainText(OTHER_NAME);
});

// contract-test: supporting surface=gui.web assertions=pii.composer.timeline-quiet-marks,pii.composer.known-people-not-private
// eslint-disable-next-line no-empty-pattern -- Playwright demands a pattern here; the page is of another engine
test("timeline: the same marks and menu in Safari's engine on iPhone and iPad", async ({}, testInfo: TestInfo) => {
	test.setTimeout(14 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const browser: Browser = await launchWebkit();
	try {
		for (const device of [IPHONE, IPAD]) await test.step(device.name, () => onDevice(browser, device, testInfo, 'webkit-'));
	} finally {
		await browser.close();
	}
});
