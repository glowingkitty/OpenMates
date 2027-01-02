/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens
/**
 * The main address shows the timeline: signed out it ends at the existing login, /dev/timeline only
 * leads there (query kept), the Apple app is told the page is ready and the theme, and the page may
 * use the microphone and the camera. Needs no account.
 */
export {};
import type { Page } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');

const base = () => process.env.PLAYWRIGHT_TEST_BASE_URL || '';

const SHELL_SCRIPT = `
  window.__shellCalls = [];
  Object.defineProperty(window, '__openmatesNativeShell', {
    value: Object.freeze({ platform: 'ios', bridgeVersion: 2 }), writable: false, configurable: false
  });
  window.webkit = { messageHandlers: { openmatesNative: { postMessage: async (message) => {
    window.__shellCalls.push(message.type);
    if (message.type === 'ready') return { elapsedMS: 1 };
    return { ok: true };
  } } } };
`;

test.beforeEach(({ page }: { page: Page }) =>
	page.addInitScript(() => localStorage.setItem('openmates:last-auth-method', 'email'))
);

// contract-test: tooling
test('the main address shows the timeline shell, signed out at the login', async ({ page }: { page: Page }) => {
	test.setTimeout(120_000);
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	await page.goto(`${base()}/?day=day`, { waitUntil: 'commit' });
	await expect(page.getByTestId('tl-signed-out')).toBeVisible({ timeout: 60_000 });
	expect(new URL(page.url()).pathname).toBe('/');
	expect(errors, 'uncaught page errors').toEqual([]);
});

// contract-test: tooling
test('/dev/timeline only leads to the main address and keeps the query', async ({ page }: { page: Page }) => {
	test.setTimeout(120_000);
	await page.goto(`${base()}/dev/timeline?day=day`, { waitUntil: 'commit' });
	await expect(page.getByTestId('tl-signed-out')).toBeVisible({ timeout: 60_000 });
	const url = new URL(page.url());
	expect(url.pathname).toBe('/');
	expect(url.searchParams.get('day')).toBe('day');
});

// contract-test: tooling
test('the Apple app is told the page is ready', async ({ page }: { page: Page }) => {
	test.setTimeout(120_000);
	await page.addInitScript(SHELL_SCRIPT);
	await page.goto(`${base()}/?day=day`, { waitUntil: 'commit' });
	await expect(page.getByTestId('tl-signed-out')).toBeVisible({ timeout: 60_000 });
	await expect
		.poll(() => page.evaluate(() => (window as unknown as { __shellCalls: string[] }).__shellCalls), { timeout: 30_000 })
		.toEqual(expect.arrayContaining(['ready', 'theme']));
});

// contract-test: tooling
test('the main address may use the microphone and the camera', async ({ page }: { page: Page }) => {
	test.setTimeout(120_000);
	const response = await page.goto(`${base()}/`, { waitUntil: 'commit' });
	// A prerendered page passes no server hook (the deployed page gets its header from vercel.json,
	// checked by a unit test); where a header is sent, it must not close the devices.
	const policy = response?.headers()['permissions-policy'] ?? 'microphone=(self), camera=(self)';
	expect(policy).not.toContain('microphone=()');
	expect(policy).not.toContain('camera=()');
});

// contract-test: tooling
test('a shared chat link from the server leads to the share page, the key never goes to the server', async ({ page }: { page: Page }) => {
	test.setTimeout(120_000);
	const key = 'SYNTHETICKEY123';
	const requests: string[] = [];
	page.on('request', (request) => requests.push(request.url()));
	await page.goto(`${base()}/#share-chat-id=example-chat&key=${key}`, { waitUntil: 'commit' });
	await expect.poll(() => new URL(page.url()).pathname, { timeout: 60_000 }).toBe('/share/chat/example-chat');
	expect(new URL(page.url()).hash).toContain(`key=${key}`);
	expect(requests.filter((url) => url.includes(key)), 'requests that carry the key').toEqual([]);
});

// contract-test: tooling
test('a shared result link from the server leads to the share page of the result, the key never goes to the server', async ({ page }: { page: Page }) => {
	test.setTimeout(120_000);
	const key = 'SYNTHETICKEY456';
	const requests: string[] = [];
	page.on('request', (request) => requests.push(request.url()));
	await page.goto(`${base()}/#embed-id=example-result&fullscreen=true&key=${key}`, { waitUntil: 'commit' });
	await expect.poll(() => new URL(page.url()).pathname, { timeout: 60_000 }).toBe('/share/embed/example-result');
	expect(new URL(page.url()).hash).toContain(`key=${key}`);
	expect(requests.filter((url) => url.includes(key)), 'requests that carry the key').toEqual([]);
});

// contract-test: tooling
test('a sign-up link opens the sign-up for someone without an account, and leaves no loop', async ({ page }: { page: Page }) => {
	test.setTimeout(120_000);
	await page.goto(`${base()}/#signup/basics`, { waitUntil: 'commit' });
	// playwright-determinism: allow - the sign-up of the shared login has no test id
	await expect(page.locator('.signup-content').first()).toBeVisible({ timeout: 90_000 });
	expect(new URL(page.url()).pathname).toBe('/');
	expect(new URL(page.url()).hash).toBe('');
});

// contract-test: tooling
test('a public event link without a key shows the event to a visitor and stays there', async ({ page }: { page: Page }) => {
	test.setTimeout(120_000);
	await page.goto(`${base()}/#embed-id=openmates-community-hour-2026-09-29`, { waitUntil: 'commit' });
	await expect.poll(() => new URL(page.url()).pathname, { timeout: 90_000 }).toMatch(/^\/events\/[A-Za-z0-9_-]+$/);
	await expect(page.locator('h1').first()).toBeVisible({ timeout: 30_000 });
	// playwright-determinism: allow - the page must stay put for a while, no later page state to wait for
	await page.waitForTimeout(3_000);
	expect(new URL(page.url()).pathname).toMatch(/^\/events\//);
});

// contract-test: tooling
test('after sign-in the background parts of the app start, after the first screen', async ({ page }) => {
	test.setTimeout(240_000);
	await loginToTestAccount(page);
	await page.goto('/');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	// initializeApp installs the debug helpers together with the job runners and relays.
	await page.waitForFunction(() => typeof (window as unknown as { debug?: unknown }).debug === 'function', undefined, { timeout: 60_000 });
});
