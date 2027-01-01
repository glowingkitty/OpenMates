/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed messages only, no sound is played or recorded
/**
 * A question the server does not take is never left standing as if an answer were coming. The server
 * keeps three chats ready and gives none of them up while a result in it waits for this device's
 * confirmation. Here those confirmations are held back for three answers, so the server itself refuses
 * the fourth question. Its card and its chat say so, also after a reload and after signing out and in
 * again. The answers are prepared ones, the refusal and the second try are real. The second try is
 * made without a reload before it: after one the shared sending code packs the question anew, and the
 * server still turns that down (TASK-2469). The question then goes on saying that it was not sent.
 * An empty wallet is a refusal too: the server's own sentence stands where the answer would.
 */
export {};
import type { Page, TestInfo, WebSocketRoute } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { emptyWallet } = require('./helpers/empty-wallet');
const { settled } = require('./helpers/settled');

const { email, password, otpKey } = getTestAccount();
const TRAINS = ['Find train connections from Berlin to Munich', 'Which trains go from Berlin to Munich in May?', 'Trains from Berlin to Munich on a Sunday'];
const QUESTION = 'What is the capital of Germany?';
const ANSWERED_MS = 90_000;

type Frame = { type?: string; payload?: Record<string, unknown> };

function read(frame: string | Buffer): Frame {
	try {
		return JSON.parse(frame.toString()) as Frame;
	} catch {
		// Heartbeats are no messages of the app.
		return {};
	}
}

/** Holds back what confirms a result as stored until `release`, and notes what the server says. */
async function holdConfirmations(page: Page) {
	const seen = { results: new Set<string>(), refused: [] as string[] };
	let held: (string | Buffer)[] = [];
	// Sending again opens a new connection; what was held back goes out over the one in use.
	let server: WebSocketRoute | undefined;
	let holding = true;
	await page.routeWebSocket(/\/v1\/ws(?:\?|$)/, (socket: WebSocketRoute) => {
		const own = socket.connectToServer();
		server = own;
		socket.onMessage((frame) => {
			const { type, payload } = read(frame);
			if (type === 'store_embed') seen.results.add(String(payload?.embed_id));
			if (type === 'store_embed' && holding) held.push(frame);
			else own.send(frame);
		});
		own.onMessage((frame) => {
			const { type, payload } = read(frame);
			if (type === 'error' && String(payload?.message).startsWith('Failed to process message')) seen.refused.push(String(payload?.chat_id));
			socket.send(frame);
		});
	});
	const release = (): void => {
		holding = false;
		for (const frame of held) server?.send(frame);
		held = [];
	};
	return { seen, release };
}

type Watching = Window & { __technical?: string[] };
/** Looks at every drawn frame: a technical sentence that stands there only for a moment is found as well. */
const watchTechnical = (): void => {
	const own = window as Watching;
	own.__technical = [];
	const look = (): void => {
		for (const el of document.querySelectorAll('[data-testid="notification-message"]')) {
			const words = el.textContent ?? '';
			if (words.includes('Server error') && !own.__technical?.includes(words)) own.__technical?.push(words);
		}
		requestAnimationFrame(look);
	};
	requestAnimationFrame(look);
};
const nothingTechnical = async (page: Page): Promise<void> =>
	expect(await page.evaluate(() => (window as Watching).__technical), 'no technical sentence was drawn in any frame').toEqual([]);

/** The whole notice and its close button lie on the screen, and nothing of its words is cut. */
async function noticeFits(page: Page): Promise<void> {
	const width = page.viewportSize()?.width ?? 0;
	for (const part of [page.getByTestId('tl-toast'), page.getByTestId('notification-dismiss')]) {
		const box = await part.boundingBox();
		expect(box && box.x >= 0 && box.x + box.width <= width, 'inside the screen').toBe(true);
	}
	const cut = await page.getByTestId('tl-toast').evaluate((el: Element) => el.scrollWidth - el.clientWidth);
	expect(cut, 'no words run out of it').toBeLessThanOrEqual(1);
}

async function questionFirst(page: Page): Promise<void> {
	const [question, answer] = [await page.getByTestId('tl-msg-user').boundingBox(), await page.getByTestId('tl-msg-assistant').boundingBox()];
	expect(question && answer && question.y < answer.y, 'the question stands above its answer').toBe(true);
}

async function ask(page: Page, words: string): Promise<void> {
	const field = page.getByTestId('tl-field');
	if (!(await field.isVisible())) await page.getByTestId('tl-type').click({ timeout: 60_000 });
	await expect(field).toBeFocused();
	await page.keyboard.insertText(words);
	await page.getByTestId('tl-send').click();
	await expect(field, 'the words have gone out').toHaveCount(0, { timeout: ANSWERED_MS });
}

async function openTimeline(page: Page, theme: 'light' | 'dark' = 'light'): Promise<void> {
	await page.goto(`/dev/timeline?day=day&theme=${theme}`);
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
}

/** Opens the chat of a card, whether the card stands large or small: another chat that moves takes the large place. */
async function openCard(page: Page, chatId: string): Promise<void> {
	const own = `[data-testid="tl-card"][data-card-id="${chatId}"]`;
	await page.locator(`${own} [data-testid="tl-hero-open"], button${own}`).first().click();
}

/** The card on the timeline and the question in its opened chat both say that it was not sent. */
async function saysSo(page: Page, chatId: string, testInfo: TestInfo, when: string): Promise<void> {
	const card = page.locator(`[data-testid="tl-card"][data-card-id="${chatId}"]`).first();
	await expect(card, `${when}: the card needs the person`).toHaveAttribute('data-state', 'needs_you', { timeout: 60_000 });
	await expect(card.getByTestId('tl-hero-asks')).toContainText('Not sent yet');
	await expect(card).toContainText(QUESTION);
	await settled(page);
	await testInfo.attach(`${when}-card.png`, { body: await page.screenshot(), contentType: 'image/png' });
	await openCard(page, chatId);
	const again = page.getByTestId('tl-msg-refused');
	await expect(again).toHaveText('Not sent yet. Tap to try again.', { timeout: 60_000 });
	await expect(again).toBeInViewport();
	await expect(page.getByTestId('tl-chat-working'), 'nothing claims that an answer is coming').toHaveCount(0);
	await settled(page);
	await testInfo.attach(`${when}-chat.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

/** Three answers wait for this device's confirmation, so the server refuses the fourth question; the card and the chat of that question say it. */
async function refusedQuestion(page: Page, testInfo: TestInfo): Promise<Awaited<ReturnType<typeof holdConfirmations>>> {
	const held = await holdConfirmations(page);
	await page.addInitScript(watchTechnical);
	const { seen } = held;
	await loginToTestAccount(page);
	await installE2EServerContentOverrideGate(page, 'timeline-refused-question');
	await openTimeline(page);

	await test.step('three answers whose results are not confirmed', async () => {
		for (const [i, words] of TRAINS.entries()) {
			await ask(page, withMockMarker(words, 'travel_train_web', 'instant'));
			await expect.poll(() => seen.results.size, { timeout: ANSWERED_MS, message: `result ${i + 1} wants to be confirmed` }).toBeGreaterThan(i);
		}
	});

	await test.step('the server refuses the fourth question, and the person is told', async () => {
		await ask(page, withMockMarker(QUESTION, 'chat_flow_capital', 'instant'));
		await expect.poll(() => seen.refused.length, { timeout: 60_000, message: 'the server refuses it' }).toBe(1);
		await expect(page.getByTestId('tl-toast')).toContainText('A question was not sent');
		await expect(() => noticeFits(page)).toPass({ timeout: 3_000 });
		await nothingTechnical(page);
		await testInfo.attach('refused-on-the-timeline.png', { body: await page.screenshot(), contentType: 'image/png' });
	});

	await test.step('its card and its chat say it', () => saysSo(page, seen.refused[0], testInfo, 'refused'));
	return held;
}

test.describe.configure({ retries: 0 });
test.beforeEach(async ({ page }: { page: Page }) => {
	test.setTimeout(10 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize({ width: 390, height: 844 });
});

// contract-test: tooling
test('timeline: a question the server refuses says so and goes out with a second try', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	const { seen, release } = await refusedQuestion(page, testInfo);
	const again = page.getByTestId('tl-msg-refused');

	await test.step('refused once more, it says so once more', async () => {
		await again.click();
		await expect.poll(() => seen.refused.length, { timeout: 60_000 }).toBeGreaterThan(1);
		await expect(again).toBeVisible();
		await expect(page.getByText('Server error')).toHaveCount(0);
	});

	await test.step('a tap sends it as soon as the server can take it, and only once', async () => {
		release();
		// Nobody tells the page when the server has room, so it is asked as a person would: by a tap.
		await expect(async () => {
			if (await again.isVisible()) await again.click();
			await expect(page.getByTestId('tl-msg-assistant')).toContainText('Berlin', { timeout: 25_000 });
		}).toPass({ timeout: 3 * 60_000 });
		await expect(again).toHaveCount(0);
		await expect(page.getByTestId('tl-msg-user'), 'the question stands there once').toHaveCount(1);
		await expect(page.getByTestId('tl-msg-assistant'), 'and has one answer').toHaveCount(1);
		await settled(page);
		await questionFirst(page);
		await nothingTechnical(page);
		await testInfo.attach('answered-after-all.png', { body: await page.screenshot(), contentType: 'image/png' });
	});
});

// contract-test: tooling
test('timeline: a refused question is still known after a reload and after signing out and in again', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	const { seen } = await refusedQuestion(page, testInfo);

	await test.step('both still say it after a reload', async () => {
		await openTimeline(page);
		await saysSo(page, seen.refused[0], testInfo, 'reloaded');
		await nothingTechnical(page);
	});

	await test.step('and after signing out and in again', async () => {
		// The person leaves the chat first: the profile picture is on the timeline.
		await openTimeline(page);
		await page.getByTestId('tl-profile').click();
		await page.getByTestId('tl-set-logout').click();
		await expect(page.locator('[data-testid="tl-ready"][data-phase="signedIn"]')).toHaveCount(0, { timeout: 30_000 });
		await loginToTestAccount(page);
		await openTimeline(page);
		await saysSo(page, seen.refused[0], testInfo, 'signed-in-again');
	});
});

/** The chat sets a curly apostrophe, the card shows the sentence as it was stored, without its full stop. */
const NO_CREDITS = /You don['’]t have enough credits to complete this request/;

/** The card says it in one sentence and the chat in full, where the answer would stand. */
async function saysNoCredits(page: Page, chatId: string, testInfo: TestInfo, when: string): Promise<void> {
	const card = page.locator(`[data-testid="tl-card"][data-card-id="${chatId}"]`).first();
	await expect(card, `${when}: the card is not at work any more`).toHaveAttribute('data-state', 'done', { timeout: 60_000 });
	await expect(card).toContainText(QUESTION);
	if ((await card.getAttribute('data-hero')) === 'true') await expect(card).toContainText(NO_CREDITS);
	await expect(card).not.toContainText('Working on your reply');
	await settled(page);
	await testInfo.attach(`no-credits-${when}-card.png`, { body: await page.screenshot(), contentType: 'image/png' });
	await openCard(page, chatId);
	const answer = page.getByTestId('tl-msg-assistant');
	await expect(answer).toContainText(NO_CREDITS, { timeout: 60_000 });
	await expect(answer, 'in full').toContainText('Please buy more credits');
	await expect(answer).toHaveCount(1);
	await expect(answer).toBeInViewport();
	await expect(page.getByTestId('tl-msg-user')).toHaveCount(1);
	await expect(page.getByTestId('tl-msg-refused'), 'nothing to send again without credits').toHaveCount(0);
	await expect(page.getByTestId('tl-chat-working'), 'nothing claims that an answer is coming').toHaveCount(0);
	await settled(page);
	await questionFirst(page);
	await testInfo.attach(`no-credits-${when}-chat.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

// contract-test: tooling
test('timeline: with an empty wallet the card and the chat say so, also after a reload', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	const account = getTestAccount(2);
	skipWithoutCredentials(test, account.email, account.password, account.otpKey);
	await loginToTestAccount(page, undefined, undefined, { credentials: account });
	emptyWallet(account.email);
	await openTimeline(page);
	await ask(page, QUESTION);
	const card = page.locator('[data-testid="tl-card"][data-hero="true"]');
	await expect(card).toContainText(QUESTION, { timeout: 30_000 });
	await expect(card, 'the card says why there is no answer').toContainText(NO_CREDITS, { timeout: ANSWERED_MS });
	const chatId = (await card.getAttribute('data-card-id')) ?? '';

	await test.step('at once', () => saysNoCredits(page, chatId, testInfo, 'light'));
	await test.step('after a reload, in the dark', async () => {
		await openTimeline(page, 'dark');
		await saysNoCredits(page, chatId, testInfo, 'reloaded-dark');
	});
});
