/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens without sound
/**
 * Timeline interface (/dev/timeline): a question is sent in an account with older chats and nothing planned,
 * so the list ends at Now. Its large card stands above the input as a whole: on a phone and on a
 * low screen, after the keyboard closed. The times of
 * the older chats are set in the disposable test database. Attaches `sent-<name>.png`.
 */
export {};
import type { Browser, Page } from '@playwright/test';
import type { FinishedChat } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { createIsolatedBrowserContext, declareTestState, loginToTestAccount } = require('../helpers/chat-test-helpers');
const { attachShot, openTimeline } = require('./helpers/shoot-state');
const { settled } = require('./helpers/settled');
const { storeFinishedChats } = require('./helpers/store-finished-chats');
const { setChatTimes } = require('./helpers/isolated-chat-dates');

const { email, password, otpKey } = getTestAccount();
const FRESH_DEVICE = declareTestState({
	auth: 'signs in again',
	browserStorage: 'fresh',
	account: 'the test account of this run',
	chat: 'only what the server brings',
	notifications: 'account defaults',
	securityReminders: 'account defaults'
});
const HOUR = 3600;
const OLDER: FinishedChat[] = [
	'Bread without kneading', 'Night train to Vienna', 'Tomatoes on the balcony', 'Tyres for the winter',
	'Present for a teacher', 'Learning Spanish verbs', 'Old photos in one album', 'Letter to the landlord'
].map((title, i) => ({
	id: randomUUID(), title, icon: 'leaf', category: 'general_knowledge', at: Math.floor(Date.now() / 1000) - (i + 3) * HOUR, embeds: [],
	question: `Please help me with this: ${title}`, answer: `Here is what I found for "${title}".`
}));

test.describe.configure({ retries: 0 });

/** Keeps every change of the list's place and size, and who wrote the place, for the log of a failure. */
function traceList(): void {
	const log: string[] = [];
	(window as unknown as { listTrace: string[] }).listTrace = log;
	const place = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
	const isList = (el: Element) => el instanceof HTMLElement && el.dataset.testid === 'tl-scroll';
	Object.defineProperty(Element.prototype, 'scrollTop', {
		...place,
		set(this: Element, to: number) {
			if (isList(this)) log.push(`${Math.round(performance.now())} write ${Math.round(to)}`);
			place.set!.call(this, to);
		}
	});
	let was = '';
	const look = () => {
		const el = document.querySelector<HTMLElement>('[data-testid="tl-scroll"]');
		if (el) {
			const hero = el.querySelector<HTMLElement>('[data-hero="true"]');
			const now = `y ${Math.round(place.get!.call(el))} of ${el.scrollHeight - el.clientHeight} view ${el.clientHeight} cards ${el.querySelectorAll('[data-card-id]').length} hero ${hero?.dataset.state ?? '-'}`;
			if (now !== was) log.push(`${Math.round(performance.now())} ${now}`);
			was = now;
		}
		requestAnimationFrame(look);
	};
	requestAnimationFrame(look);
}

// contract-test: tooling
test('timeline: the large card of a sent question is on the screen as a whole', async ({ page: first, browser }: { page: Page; browser: Browser }) => {
	test.setTimeout(15 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(first);
	await storeFinishedChats(first, OLDER);
	await first.close();
	// Jobs that store the answers late would change a time again.
	await new Promise((resolve) => setTimeout(resolve, 10_000));
	await setChatTimes(Object.fromEntries(OLDER.map((c) => [c.id, c.at])));

	const context = await createIsolatedBrowserContext(browser, FRESH_DEVICE, { viewport: { width: 390, height: 844 } });
	const page: Page = await context.newPage();
	const pageErrors: string[] = [];
	page.on('pageerror', (e) => pageErrors.push(e.message.slice(0, 300)));
	page.on('console', (m) => {
		if (m.text().startsWith('[timeline/input]')) console.log(m.text().slice(0, 300));
	});
	await page.addInitScript(traceList);
	await loginToTestAccount(page);

	const place = (el: HTMLElement) => {
		const view = el.closest('[data-testid="tl-scroll"]')!;
		const box = el.getBoundingClientRect();
		const edge = view.getBoundingClientRect();
		return {
			above: Math.round(box.top - edge.top),
			below: Math.round(edge.bottom - box.bottom),
			left: Math.round(view.scrollHeight - view.clientHeight - view.scrollTop)
		};
	};
	const cut: string[] = [];
	for (const [name, height, keyboard] of [['phone', 844, 300], ['low', 667, 260]] as const) {
		await page.setViewportSize({ width: 390, height });
		await installE2EServerContentOverrideGate(page, `timeline-sent-${name}`);
		await openTimeline(page, 'theme=light&day=day', 'tl-card');
		await expect.poll(() => page.getByTestId('tl-card').count(), { timeout: 60_000 }).toBeGreaterThanOrEqual(6);
		await settled(page);
		await expect(page.locator('[data-testid="tl-card"][data-state="next"]')).toHaveCount(0);
		await expect(page.locator('[data-hero="true"]')).toHaveCount(0);
		await attachShot(page, `before-${name}`);
		await page.getByTestId('tl-type').click();
		await expect(page.getByTestId('tl-field')).toBeFocused();
		// The keyboard of a phone takes the lower part of the page and gives it back after sending.
		await page.setViewportSize({ width: 390, height: height - keyboard });
		await page.keyboard.insertText(withMockMarker('What is the capital of Germany?', 'chat_flow_capital', 'slow'));
		await page.getByTestId('tl-send').click();
		const large = page.locator('[data-hero="true"]');
		const trace = async (): Promise<void> => {
			const steps: string[] = await page.evaluate(() => (window as unknown as { listTrace: string[] }).listTrace.slice(-120));
			console.log(`[list, ${name}] ${steps.join(' | ')}`);
		};
		await expect(large).toBeVisible({ timeout: 60_000 });
		await page.setViewportSize({ width: 390, height });
		await settled(page);
		const at = await large.evaluate(place);
		await trace();
		console.log(`[large card, ${name}] ${JSON.stringify(at)}`);
		await attachShot(page, `sent-${name}`);
		if (at.above < 0 || at.below < 0) cut.push(`${name}: ${JSON.stringify(at)}`);
		// The page is left only once the answer is there.
		await expect(large).toHaveAttribute('data-state', 'done', { timeout: 90_000 });
	}
	expect(cut, 'the large card after sending is cut off').toEqual([]);
	expect(pageErrors).toEqual([]);
	await context.close();
});
