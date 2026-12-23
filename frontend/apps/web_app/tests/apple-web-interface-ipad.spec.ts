/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * The Apple app's web interface on iPad (owner, TestFlight build 124), in
 * WebKit (the engine of the app's web view) with the marker and message
 * handler the iOS shell installs (WebShellBridge.swift).
 *
 * Playwright WebKit has no iOS safe areas or software keyboard, so the spec
 * supplies what the app gives the page: the body is the safe area
 * (app.html), and a docked keyboard makes the web view itself shorter
 * (WebShellHostView.swift, WebShellKeyboardFrame), so "keyboard open" is the
 * viewport minus the keyboard, with the root page never moved.
 *
 * Covers: portrait, landscape, Split View and Stage Manager window sizes with
 * the start screen filling the screen and the whole composer visible, no page
 * zoom, Report Issue typed into in landscape with the keyboard up, and the
 * dimmed chat behind the settings panel at every width.
 */
import type { Page, TestInfo } from '@playwright/test';
import { expectIconsAndFontsLoaded } from './helpers/screen-ready';

const { expect, test } = require('./helpers/cookie-audit');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
const { getE2EDebugUrl } = require('./signup-flow-helpers');
const { keepAuthCookiesOnPlainHttpWebKit } = require('./helpers/webkit-local-cookies');

// The app shell's service worker is not under test here (see the iPhone spec).
test.use({ serviceWorkers: 'block' });

const SHELL_SCRIPT = `
  Object.defineProperty(window, '__openmatesNativeShell', {
    value: Object.freeze({ platform: 'ios', bridgeVersion: 2, touch: true }), writable: false, configurable: false
  });
  window.webkit = Object.assign(window.webkit || {}, { messageHandlers: { openmatesNative: { postMessage: async (message) => {
    if (message.type === 'ready') return { elapsedMS: 1 };
    return { ok: true };
  } } } });
`;

/** iPad screens and windows (points) with the safe area WKWebView reports. */
const IPAD_SIZES = [
	{ name: 'ipad-11-portrait', width: 820, height: 1180, top: 24, bottom: 20 },
	{ name: 'ipad-11-landscape', width: 1180, height: 820, top: 24, bottom: 20 },
	{ name: 'ipad-13-portrait', width: 1032, height: 1376, top: 24, bottom: 20 },
	{ name: 'ipad-13-landscape', width: 1376, height: 1032, top: 24, bottom: 20 },
	{ name: 'split-view-half', width: 590, height: 820, top: 24, bottom: 20 },
	{ name: 'split-view-third', width: 375, height: 820, top: 24, bottom: 20 },
	{ name: 'split-view-two-thirds', width: 780, height: 820, top: 24, bottom: 20 },
	{ name: 'stage-manager-window', width: 900, height: 700, top: 0, bottom: 0 }
];
/** A docked iPad keyboard in landscape, with its suggestion bar. */
const LANDSCAPE_KEYBOARD = 398;

async function attachScreen(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await expectIconsAndFontsLoaded(page);
	await testInfo.attach(name, { body: await page.screenshot(), contentType: 'image/png' });
}

/** The size the app gives the page: the web view and the safe area inside it. */
async function useWindow(page: Page, size: { width: number; height: number; top: number; bottom: number }) {
	await page.setViewportSize({ width: size.width, height: size.height });
	await page.evaluate(({ top, bottom }) => {
		document.body.style.top = `${top}px`;
		document.body.style.bottom = `${bottom}px`;
		window.dispatchEvent(new Event('resize'));
	}, size);
}

async function expectFillsWindow(page: Page, size: (typeof IPAD_SIZES)[number]): Promise<void> {
	const main = page.getByTestId('main-content');
	const composer = page.getByTestId('message-field').first();
	const bottom = size.height - size.bottom;
	await expect.poll(async () => {
		const box = await main.boundingBox();
		return box ? Math.max(Math.abs(box.y - size.top), Math.abs(box.y + box.height - bottom)) : Infinity;
	}, { message: `${size.name}: the app fills the safe area, no empty band` }).toBeLessThan(1);
	await expect(composer).toBeVisible();
	const bounds = await composer.boundingBox();
	expect(bounds!.y + bounds!.height, `${size.name}: the whole composer is visible`).toBeLessThanOrEqual(bottom + 1);
	const layout = await page.evaluate(() => ({
		overflow: document.documentElement.scrollWidth - window.innerWidth,
		scale: window.visualViewport?.scale ?? 1
	}));
	expect(layout.overflow, `${size.name}: nothing wider than the window`).toBeLessThanOrEqual(0);
	expect(layout.scale, `${size.name}: the page is not zoomed`).toBe(1);
}

// contract-test: direct surface=gui.web assertions=apple-web-interface.shell.ipad-layout
test('web interface on an iPad: every size, Report Issue with the keyboard, dimmed chat', async (
	{ page, browserName }: { page: Page; browserName: string },
	testInfo: TestInfo
) => {
	test.setTimeout(240_000);
	await page.setViewportSize({ width: IPAD_SIZES[0].width, height: IPAD_SIZES[0].height });
	await keepAuthCookiesOnPlainHttpWebKit(page.context(), browserName);
	await page.addInitScript(SHELL_SCRIPT);
	await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: true });

	// No zoom in the app, not even into a focused field with small text.
	const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
	expect(viewport).toContain('maximum-scale=1');
	expect(viewport).toContain('user-scalable=no');
	expect(viewport).toContain('viewport-fit=cover');

	for (const size of IPAD_SIZES) {
		await useWindow(page, size);
		await expectFillsWindow(page, size);
		await attachScreen(page, testInfo, `${size.name}-start-screen`);
	}

	// Landscape: Report Issue, then the keyboard comes up for its text field.
	const landscape = IPAD_SIZES[1];
	await useWindow(page, landscape);
	await page.getByTestId('profile-container').click();
	const settings = page.locator('[data-testid="settings-menu"].visible');
	await expect(settings).toBeVisible({ timeout: 10_000 });
	const backdrop = page.getByTestId('settings-chat-backdrop');
	await expect(backdrop, 'the chat behind the panel is dimmed in landscape too').toHaveClass(/visible/);
	await settings.getByRole('menuitem', { name: /report.*issue|issue.*report/i }).first().click();
	await expect(page.getByTestId('report-issue-form')).toBeVisible({ timeout: 10_000 });
	await expect(backdrop, 'Report Issue dims the chat like the other panels').toHaveClass(/visible/);
	await attachScreen(page, testInfo, 'ipad-11-landscape-report-issue');

	const field = page.getByTestId('report-issue-title');
	await field.focus();
	// The app ends the web view at the keyboard; the home indicator is under the keyboard.
	await useWindow(page, { ...landscape, height: landscape.height - LANDSCAPE_KEYBOARD, bottom: 0 });
	await expect(settings).toBeVisible();
	await expect(field).toBeVisible();
	await expect(field).toBeInViewport();
	await field.pressSequentially('The screen stays visible.');
	const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
	expect(scroll, 'the root page never moves for the keyboard').toEqual({ x: 0, y: 0 });
	await attachScreen(page, testInfo, 'ipad-11-landscape-report-issue-keyboard');

	// Keyboard down: the full window again; a tap on the dimmed chat closes the panel.
	await useWindow(page, landscape);
	await expect(page.getByTestId('report-issue-form')).toBeInViewport();
	await backdrop.click({ position: { x: 40, y: landscape.height / 2 } });
	await expect(settings).toBeHidden({ timeout: 10_000 });
	await expectFillsWindow(page, landscape);
	await attachScreen(page, testInfo, 'ipad-11-landscape-after-report-issue');
});
