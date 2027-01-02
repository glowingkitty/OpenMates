// playwright-account: not_required reason=isolated_component_preview
// proof-audio: not_required reason=notices are judged by look and movement, no sound
import { expect, test } from '../helpers/cookie-audit';
import type { Locator, Page } from '@playwright/test';

/**
 * The notices of the timeline interface on their preview page, with invented content: the deck,
 * its three forms, dragging, waiting, and which chats raise none. The same store as in the app.
 */
const URL = '/dev/preview/timeline-notifications';
const PHONE = { width: 390, height: 844 };

const deck = (page: Page): Locator => page.getByTestId('notification-stack');
const front = (page: Page): Locator => page.locator('[data-testid="notification-stack-item"][data-stack-depth="0"]:not(.gone)');

/** A card that is leaving still wears its number until it is gone. */
const count = (page: Page): Locator => front(page).getByTestId('tl-notice-count');

async function open(page: Page, query: string): Promise<void> {
	// The app's one-time notice about sounds counts as seen; it has its own test.
	await page.addInitScript(() => localStorage.setItem('openmates_event_sound_notice_shown', 'true'));
	await page.goto(`${URL}?${query}`);
	await expect(page.getByTestId('component-preview-canvas')).toBeVisible({ timeout: 60_000 });
}

/** The front card has arrived and stands still. */
async function settled(page: Page): Promise<void> {
	await expect(front(page)).toBeVisible();
	await expect
		.poll(() => front(page).evaluate((el) => el.getAnimations().filter((a) => a.playState === 'running').length))
		.toBe(0);
}

/** One raised after it is there and alone: the one before it raised nothing. */
async function onlyNotice(page: Page, title: string): Promise<void> {
	await expect(front(page).getByTestId('notification-title')).toHaveText(title);
	await expect(page.getByTestId('notification-stack-item')).toHaveCount(1);
}

async function pull(page: Page, dy: number, steps: number, pause = 0): Promise<void> {
	const box = await front(page).boundingBox();
	if (!box) throw new Error('no front card');
	const x = box.x + box.width / 2;
	const y = box.y + box.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	for (let i = 1; i <= steps; i++) {
		await page.mouse.move(x, y + (dy * i) / steps);
		if (pause) await page.waitForTimeout(pause); // playwright-determinism: allow (the speed of the hand is what is tested, not a wait for state)
	}
}

test.use({ viewport: PHONE });
// The first page of a fresh server takes about 25 s to build before anything is drawn.
test.describe.configure({ timeout: 90_000 });

// contract-test: tooling
test('newest in front, two edges behind it, the number of all, and X closes only the front one', async ({ page }) => {
	await open(page, 'show=upd,err,done,ask');
	await settled(page);
	await expect(page.getByTestId('notification-stack-item')).toHaveCount(3);
	await expect(count(page)).toHaveText('4');
	await expect(front(page).getByTestId('notification-title')).toHaveText('Bakery website');
	await expect(front(page).getByTestId('notification-message')).toHaveText('Which direction should I continue with?');
	for (const depth of [1, 2]) {
		const behind = page.locator(`[data-stack-depth="${depth}"]`);
		await expect(behind).toHaveAttribute('inert', '');
		await expect(behind).toHaveAttribute('aria-hidden', 'true');
	}
	const dismiss = front(page).getByRole('button', { name: 'Dismiss' });
	await dismiss.click();
	await expect(front(page).getByTestId('notification-title')).toHaveText('App start');
	await expect(count(page)).toHaveText('3');
	for (const title of ['Not sent', 'New version']) {
		await front(page).getByTestId('notification-dismiss').click();
		await expect(front(page).getByTestId('notification-title')).toHaveText(title);
	}
	await expect(count(page)).toHaveCount(0);
	await front(page).getByTestId('notification-dismiss').click();
	await expect(deck(page)).toHaveCount(0);
});

// contract-test: tooling
test('the front card follows the mouse, springs back when let go early and leaves when pulled out', async ({ page }) => {
	await open(page, 'show=upd,done');
	await settled(page);
	const at = async (): Promise<number> => (await front(page).boundingBox())?.y ?? NaN;
	const rest = await at();

	await pull(page, -30, 6, 40);
	expect(await at()).toBeCloseTo(rest - 30, 0);
	await expect(page.locator('[data-stack-depth="1"].up')).toHaveCount(1);
	await page.waitForTimeout(120); // playwright-determinism: allow (the hand rests before it lets go, so this is no flick)
	await page.mouse.up();
	await expect.poll(at).toBeCloseTo(rest, 0);
	// Neither opened by the drag nor by letting go.
	await expect(page.getByTestId('where')).toHaveText('');

	await pull(page, 60, 6, 20);
	expect(await at(), 'pulled down it gives a little').toBeLessThan(rest + 15);
	await page.mouse.up();
	await expect.poll(at).toBeCloseTo(rest, 0);

	await pull(page, -70, 8, 30);
	await page.mouse.up();
	await expect(front(page).getByTestId('notification-title')).toHaveText('New version');
	await expect(page.getByTestId('where')).toHaveText('');

	await settled(page);
	await pull(page, -24, 2);
	await page.mouse.up();
	await expect(deck(page), 'a short fast flick is enough').toHaveCount(0);
});

test.describe('with a finger', () => {
	test.use({ hasTouch: true });

	// contract-test: tooling
	test('a finger pulls the front card out, and a short pull springs back', async ({ page, browserName }) => {
		test.skip(browserName === 'webkit', 'Playwright cannot move a finger in WebKit; the mouse is proven there.');
		await open(page, 'show=upd,done');
		await settled(page);
		const input = await page.context().newCDPSession(page);
		const box = await front(page).boundingBox();
		if (!box) throw new Error('no front card');
		const x = box.x + box.width / 2;
		const y = box.y + box.height / 2;
		const swipe = async (dy: number): Promise<void> => {
			await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
			for (let i = 1; i <= 8; i++) {
				await input.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (dy * i) / 8 }] });
				await page.waitForTimeout(40); // playwright-determinism: allow (the speed of the finger is what is tested, not a wait for state)
			}
			await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		};
		await swipe(-30);
		await expect.poll(async () => (await front(page).boundingBox())?.y).toBeCloseTo(box.y, 0);
		await expect(page.getByTestId('where')).toHaveText('');
		await swipe(-70);
		await expect(front(page).getByTestId('notification-title')).toHaveText('New version');
		await expect(page.getByTestId('where')).toHaveText('');
	});
});

// contract-test: tooling
test('a notice that must be answered springs back, shows its whole text and has no X', async ({ page }) => {
	await open(page, 'show=consent');
	await settled(page);
	const rest = (await front(page).boundingBox())?.y ?? NaN;
	await expect(page.getByTestId('notification-dismiss')).toHaveCount(0);
	const text = front(page).getByTestId('notification-message');
	expect(await text.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
	await pull(page, -120, 6);
	await page.mouse.up();
	await expect.poll(async () => (await front(page).boundingBox())?.y).toBeCloseTo(rest, 0);
	await page.getByTestId('notification-secondary-action').click();
	await expect(page.locator('body')).toHaveAttribute('data-did', 'cancel');
	await page.getByTestId('notification-action').click();
	await expect(page.locator('body')).toHaveAttribute('data-did', 'agree');
	await expect(front(page), 'its owner closes it').toBeVisible();
});

// contract-test: tooling
test('a tap opens the card, reply opens the chat with the field, an action runs once', async ({ page }) => {
	await open(page, 'show=done');
	await settled(page);
	await page.getByTestId('tl-notice-open').click();
	await expect(page.getByTestId('where')).toHaveText('result sample-app');
	await expect(deck(page)).toHaveCount(0);

	await open(page, 'show=ask');
	await settled(page);
	await front(page).getByRole('button', { name: 'Answer' }).click();
	await expect(page.getByTestId('where')).toHaveText('chat sample-bakery typing');

	await open(page, 'show=err');
	await settled(page);
	await page.getByRole('button', { name: 'Try again' }).click();
	await expect(page.locator('body')).toHaveAttribute('data-did', 'retry');
	await expect(deck(page)).toHaveCount(0);
});

// contract-test: tooling
test('no notice for a chat whose card is on the page', async ({ page }) => {
	await open(page, 'show=done&card=sample-app');
	await expect(page.getByTestId('tl-card')).toBeVisible();
	await page.getByTestId('raise-ask').click();
	await onlyNotice(page, 'Bakery website');
});

for (const place of ['call', 'drawer']) {
	// contract-test: tooling
	test(`no notice for the conversation's chat, others still show: ${place}`, async ({ page }) => {
		await open(page, `show=done&${place}=sample-app`);
		await page.getByTestId('raise-ask').click();
		await onlyNotice(page, 'Bakery website');
	});
}

// contract-test: tooling
test('a notice taken back in the step that raised it is never drawn', async ({ page }) => {
	await open(page, '');
	await page.evaluate(() => {
		new MutationObserver(() => {
			if (document.querySelector('[data-testid="notification-stack-item"]')) document.body.dataset.drawn = 'yes';
		}).observe(document.body, { childList: true, subtree: true });
	});
	await page.getByTestId('raise-takenBack').click();
	// Two pictures later whatever that step left behind would have been drawn.
	await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
	await expect(page.locator('body')).not.toHaveAttribute('data-drawn', 'yes');
	await page.getByTestId('raise-err').click();
	await expect(page.locator('body')).toHaveAttribute('data-drawn', 'yes');
});

// contract-test: tooling
test('a short line leaves by itself, and waits while something lies over the page', async ({ page }) => {
	await open(page, '');
	await page.getByTestId('raise-toast').click();
	const line = page.getByTestId('tl-toast');
	await expect(line).toHaveAttribute('role', 'status');
	await expect(line).toContainText('Sent to the chat');
	await expect(line).toHaveCount(0, { timeout: 4_000 });

	await page.getByTestId('raise-toast').click();
	await page.getByTestId('hold').click();
	await expect(line).toBeHidden();
	await page.waitForTimeout(3_200); // playwright-determinism: allow (longer than the line would stay without the hold)
	await page.getByTestId('hold').click();
	await expect(line).toBeVisible();
	await expect(line).toHaveCount(0, { timeout: 4_000 });
});

for (const [name, size, device] of [
	['iPhone', PHONE, 'phone'],
	['iPad', { width: 820, height: 1045 }, 'phone'],
	['laptop', { width: 1280, height: 800 }, 'laptop']
] as const) {
	// contract-test: tooling
	test(`every form fits and is centred: ${name}`, async ({ page }, testInfo) => {
		// Every state is its own page load, twelve each in light and dark.
		test.setTimeout(240_000);
		await page.setViewportSize(size);
		for (const theme of ['light', 'dark']) {
			for (const show of ['done', 'upd,done,ask', 'long', 'err', 'upd', 'key', 'out', 'two', 'consent', 'busy', 'ok', 'off']) {
				await open(page, `show=${show}&theme=${theme}&device=${device}`);
				await settled(page);
				const card = await front(page).locator('.ntf').boundingBox();
				if (!card) throw new Error(`${show}: no card`);
				expect(card.x, `${show}: inside the window`).toBeGreaterThanOrEqual(11.5);
				expect(card.width, `${show}: not wider than the design`).toBeLessThanOrEqual(460.5);
				expect(card.x + card.width / 2, `${show}: centred`).toBeCloseTo(size.width / 2, 0);
				const cut = await front(page).evaluate((el) =>
					[...el.querySelectorAll<HTMLElement>('.nbt, .nx3')].some((e) => e.scrollWidth > e.clientWidth + 1)
				);
				expect(cut, `${show}: nothing sticks out`).toBe(false);
				await testInfo.attach(`${name}-${theme}-${show.replaceAll(',', '+')}`, {
					body: await page.screenshot({ clip: { x: 0, y: 0, width: size.width, height: Math.ceil(card.y + card.height + 60) } }),
					contentType: 'image/png'
				});
			}
		}
	});
}

// contract-test: tooling
test('in the Apple app the first message that went out brings the push question, once', async ({ page }) => {
	// Browsers have no push messages at present; the Apple app is known by its bridge.
	await page.addInitScript(() => {
		const app = window as unknown as Record<string, unknown>;
		app.__openmatesNativeShell = true;
		app.webkit = { messageHandlers: { openmatesNative: { postMessage: async () => ({}) } } };
		Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'default' });
	});
	await open(page, '');
	await page.getByTestId('raise-sentNot').click();
	await expect(page.locator('body')).toHaveAttribute('data-did', 'not sent');
	// Nothing went out, so nothing is asked: the next notice stands alone.
	await page.getByTestId('raise-err').click();
	await onlyNotice(page, 'Not sent');
	await front(page).getByTestId('notification-dismiss').click();
	await expect(deck(page)).toHaveCount(0);
	await page.getByTestId('raise-sent').click();
	await expect(front(page).getByTestId('notification-title')).toHaveText('Want to receive notifications when your assistant responds?');
	await settled(page);
	await test.info().attach('push-question.png', { body: await page.screenshot(), contentType: 'image/png' });
	await front(page).getByTestId('notification-secondary-action').click();
	await expect(deck(page)).toHaveCount(0);
	// It is asked only once: after the second message, too, the next notice stands alone.
	await page.evaluate(() => delete document.body.dataset.did);
	await page.getByTestId('raise-sent').click();
	await expect(page.locator('body')).toHaveAttribute('data-did', 'sent');
	await page.getByTestId('raise-err').click();
	await onlyNotice(page, 'Not sent');
});
