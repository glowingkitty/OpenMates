/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=checks which cards show while the sign-in is checked, not sound
/**
 * A returning person sees the cards stored on this device before the server has said who is signed
 * in. Until then nothing is sent; a refusal takes everything off the screen; without a network the
 * cards stay; and another account on the same device never sees them.
 */
export {};
import type { Page, Route, TestInfo, WebSocket } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');

const first = getTestAccount(1);
const second = getTestAccount(2);
const SESSION = '**/v1/auth/session';
const ASKED = 'What is the capital of Germany?';
const LATER = 'And which river flows through it?';
/** The app itself stops waiting for the answer after ten seconds and then works as without a network. */
const BEFORE_LIMIT = 8_000;

const cards = (page: Page) => page.getByTestId('tl-card');
const root = (page: Page) => page.locator('[data-confirmed]');

/** Holds every sign-in check until it is let go with an answer. */
async function holdAnswer(page: Page): Promise<(how: 'real' | 'refused') => Promise<void>> {
	let release: (how: 'real' | 'refused') => void = () => undefined;
	const held = new Promise<'real' | 'refused'>((resolve) => (release = resolve));
	await page.route(SESSION, async (route: Route) => {
		if ((await held) === 'real') return route.continue();
		return route.fulfill({ json: { success: false, message: 'Not logged in', token_refresh_needed: false } });
	});
	return async (how) => release(how);
}

/** How many chats the store of this device holds; none when the store itself is gone. */
async function storedChats(page: Page): Promise<number> {
	return page.evaluate(async () => {
		if (!(await indexedDB.databases()).some((known) => known.name === 'chats_db')) return 0;
		return new Promise<number>((resolve, reject) => {
			const opening = indexedDB.open('chats_db');
			opening.onerror = () => reject(opening.error);
			opening.onsuccess = () => {
				const store = opening.result;
				if (!store.objectStoreNames.contains('chats')) {
					store.close();
					return resolve(0);
				}
				const counting = store.transaction('chats').objectStore('chats').count();
				counting.onerror = () => reject(counting.error);
				counting.onsuccess = () => {
					store.close();
					resolve(counting.result);
				};
			};
		});
	});
}

async function open(page: Page): Promise<void> {
	await page.goto('/dev/timeline?day=day&theme=light', { waitUntil: 'commit' });
}

async function write(page: Page, words: string): Promise<void> {
	await page.getByTestId('tl-type').click();
	await expect(page.getByTestId('tl-field')).toBeFocused();
	await page.keyboard.insertText(words);
}

/** Signs in and leaves one answered chat on this device; gives the name on its card. */
async function withOneChat(page: Page): Promise<string> {
	await loginToTestAccount(page, undefined, undefined, { credentials: first });
	await installE2EServerContentOverrideGate(page, 'timeline-stored-first');
	await open(page);
	await write(page, withMockMarker(ASKED, 'chat_flow_capital', 'instant'));
	await page.getByTestId('tl-send').click();
	const card = page.locator('[data-testid="tl-card"][data-state="done"]').first();
	await expect(card).toBeAttached({ timeout: 90_000 });
	const name = (await card.locator('h3').innerText()).trim();
	expect(name.length).toBeGreaterThan(0);
	return name;
}

test.beforeEach(() => skipWithoutCredentials(test, first.email, first.password, first.otpKey));
test.afterEach(({ page }: { page: Page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

// contract-test: tooling
test('timeline: stored cards show before the sign-in answer, and a question waits for it', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(6 * 60_000);
	await withOneChat(page);
	let sent = 0;
	page.on('websocket', (socket: WebSocket) =>
		socket.on('framesent', ({ payload }: { payload: string | Buffer }) => {
			if (payload.toString().includes(LATER)) sent += 1;
		})
	);
	const answer = await holdAnswer(page);
	await open(page);
	await expect(cards(page).first()).toBeVisible({ timeout: BEFORE_LIMIT });
	await expect(root(page)).toHaveAttribute('data-confirmed', 'false');
	await testInfo.attach('before-the-answer.png', { body: await page.screenshot(), contentType: 'image/png' });
	await write(page, withMockMarker(LATER, 'chat_flow_capital', 'instant'));
	await page.getByTestId('tl-send').click();
	await expect(page.getByTestId('tl-field')).toContainText(LATER);
	await expect(root(page), 'the answer is still open').toHaveAttribute('data-confirmed', 'false');
	expect(sent, 'nothing has left the device').toBe(0);
	await answer('real');
	await expect(root(page)).toHaveAttribute('data-confirmed', 'true', { timeout: 30_000 });
	await expect.poll(() => sent, { timeout: 90_000, message: 'the question goes out by itself' }).toBeGreaterThan(0);
});

// contract-test: tooling
test('timeline: a refused sign-in takes the stored cards away and keeps them away', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(6 * 60_000);
	const name = await withOneChat(page);
	expect(await storedChats(page), 'there is something to clear').toBeGreaterThan(0);
	const answer = await holdAnswer(page);
	await open(page);
	await expect(cards(page).first()).toBeVisible({ timeout: BEFORE_LIMIT });
	await answer('refused');
	await expect(page.getByTestId('tl-signed-out')).toBeVisible({ timeout: 30_000 });
	await expect(cards(page)).toHaveCount(0);
	expect(await page.content()).not.toContain(name);
	await expect.poll(() => storedChats(page), { timeout: 30_000 }).toBe(0);
	await testInfo.attach('refused.png', { body: await page.screenshot(), contentType: 'image/png' });
	await open(page);
	await expect(page.getByTestId('tl-signed-out')).toBeVisible({ timeout: 60_000 });
	await expect(cards(page)).toHaveCount(0);
});

// contract-test: tooling
test('timeline: without an answer from the network the stored cards stay', async ({ page }: { page: Page }) => {
	test.setTimeout(6 * 60_000);
	const name = await withOneChat(page);
	await page.route(SESSION, (route: Route) => route.abort('internetdisconnected'));
	await open(page);
	await expect(cards(page).first()).toBeVisible({ timeout: 30_000 });
	await expect(root(page)).toHaveAttribute('data-confirmed', 'true', { timeout: 30_000 });
	await expect(cards(page).filter({ hasText: name }).first()).toBeVisible();
	await expect(page.getByTestId('tl-signed-out')).toHaveCount(0);
});

// contract-test: tooling
test('timeline: another account on the same device never sees the first one\'s cards', async ({ page }: { page: Page }) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, second.email, second.password, second.otpKey);
	expect(second.email, 'two different accounts').not.toBe(first.email);
	const mine = await withOneChat(page);
	const ids = await cards(page).evaluateAll((all: Element[]) => all.map((card) => card.getAttribute('data-card-id')).filter(Boolean));
	expect(ids.length).toBeGreaterThan(0);
	await page.goto('/');
	await page.getByTestId('profile-container').click();
	await page.getByRole('menuitem', { name: /logout|abmelden/i }).click();
	await expect(page.locator('[data-authenticated="true"]')).toHaveCount(0, { timeout: 15_000 });
	await loginToTestAccount(page, undefined, undefined, { credentials: second });

	const answer = await holdAnswer(page);
	await open(page);
	await expect(root(page)).toBeVisible({ timeout: 30_000 });
	const seen = async (): Promise<string> => page.content();
	expect(await seen()).not.toContain(mine);
	await answer('real');
	await expect(root(page)).toHaveAttribute('data-confirmed', 'true', { timeout: 30_000 });
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
	const html = await seen();
	for (const id of ids) expect(html).not.toContain(id);
});
