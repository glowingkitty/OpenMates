/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * The Apple app's web interface (TASK-4146) doing what a person does on an
 * iPhone, in WebKit (the engine of the app's web view; the CI workflow runs
 * `apple-web-interface*` specs in WebKit) at iPhone size, against the isolated
 * stack with committed inference fixtures. The page runs with the marker and
 * message handler the iOS shell installs (WebShellBridge.swift).
 * Covers: login, push registration through the app, sending and receiving a
 * reply, an image embed opened full screen, the chat list, and reopening a chat.
 */
export {};

const { expect, test } = require('./helpers/cookie-audit');
const {
	loginToTestAccount,
	startNewChat,
	sendMessage,
	waitForChatReady,
	setChatSidebarOpen
} = require('./helpers/chat-test-helpers');
const { getE2EDebugUrl, withMockMarker } = require('./signup-flow-helpers');
const { keepAuthCookiesOnPlainHttpWebKit } = require('./helpers/webkit-local-cookies');

// The app shell's service worker (TASK-6546) is not under test here; once it
// controls the page Playwright no longer routes its requests, so the WebKit
// cookie shim would stop seeing /v1/auth/ responses.
test.use({ serviceWorkers: 'block' });

const IPHONE_VIEWPORT = { width: 390, height: 844 };

const SHELL_SCRIPT = `
  window.__shellCalls = [];
  Object.defineProperty(window, '__openmatesNativeShell', {
    value: Object.freeze({ platform: 'ios', bridgeVersion: 1 }), writable: false, configurable: false
  });
  window.webkit = Object.assign(window.webkit || {}, { messageHandlers: { openmatesNative: { postMessage: async (message) => {
    window.__shellCalls.push(message.type);
    if (message.type === 'push.registration') {
      return {
        permission: 'granted', token: 'b'.repeat(64), device_id: 'e2e-web-interface-iphone',
        environment: 'sandbox', encryption_version: 'x25519-aesgcm-v1', platform: 'apns'
      };
    }
    if (message.type === 'ready') return { elapsedMS: 1 };
    return { ok: true };
  } } } });
`;

/**
 * The page itself never scrolls or bounces in the app (owner, TestFlight 122):
 * scrolling up and down over the header and the middle of the screen leaves
 * the header and the composer where they were. The native web view's own
 * scroll view is pinned too (WebInterfaceShellTests).
 */
async function expectRootStaysPut(page: any, testInfo: any, label: string): Promise<void> {
	const root = await page.evaluate(() => {
		const html = document.documentElement;
		const style = getComputedStyle(html);
		const body = getComputedStyle(document.body);
		return {
			marked: html.hasAttribute('data-native-shell'),
			overflow: style.overflow,
			bodyOverflow: body.overflow,
			overscroll: style.overscrollBehaviorY || style.getPropertyValue('overscroll-behavior')
		};
	});
	expect(root.marked, 'the page knows it is in the app').toBe(true);
	expect(root.overflow).toBe('hidden');
	expect(root.bodyOverflow).toBe('hidden');
	expect(root.overscroll).toContain('none');
	const header = page.getByTestId('global-header');
	const composer = page.getByTestId('message-editor').first();
	await expect(header).toBeVisible();
	await expect(composer).toBeVisible();
	const before = { header: await header.boundingBox(), composer: await composer.boundingBox() };
	for (const point of [
		{ x: IPHONE_VIEWPORT.width / 2, y: (before.header?.y ?? 0) + 10 },
		{ x: IPHONE_VIEWPORT.width / 2, y: IPHONE_VIEWPORT.height / 2 }
	]) {
		await page.mouse.move(point.x, point.y);
		for (const deltaY of [-800, 800, 800, -800]) {
			await page.mouse.wheel(0, deltaY);
			// playwright-determinism: allow (nothing must move: give a bounce time to show)
			await page.waitForTimeout(150);
		}
	}
	// playwright-determinism: allow (a rubber-band settle has no UI event to wait for)
	await page.waitForTimeout(400);
	const scroll = await page.evaluate(() => ({
		window: window.scrollY,
		root: document.scrollingElement?.scrollTop ?? 0
	}));
	expect(scroll, `${label}: the page itself did not scroll`).toEqual({ window: 0, root: 0 });
	const after = { header: await header.boundingBox(), composer: await composer.boundingBox() };
	expect(Math.abs((after.header?.y ?? -1) - (before.header?.y ?? -2)), `${label}: header stayed`).toBeLessThan(1);
	expect(Math.abs((after.composer?.y ?? -1) - (before.composer?.y ?? -2)), `${label}: composer stayed`).toBeLessThan(1);
	await attachScreen(page, testInfo, `${label}-after-swipes`);
}

async function attachScreen(page: any, testInfo: any, name: string): Promise<void> {
	await testInfo.attach(name, { body: await page.screenshot(), contentType: 'image/png' });
}

// contract-test: direct surface=gui.web assertions=apple-web-interface.flows.iphone-core,apple-web-interface.push.web-registers-device,apple-web-interface.shell.fixed-root,apple-web-interface.shell.edge-to-edge
test('web interface on an iPhone: login, reply, full-screen embed and chat list', async (
	{ page, browserName }: { page: any; browserName: string },
	testInfo: any
) => {
	test.setTimeout(240_000);
	expect(process.env.E2E_USE_MOCKS, 'This flow requires committed inference fixtures').toBeTruthy();
	expect(process.env.E2E_RECORD_FIXTURES).toBeFalsy();
	await page.setViewportSize(IPHONE_VIEWPORT);
	await keepAuthCookiesOnPlainHttpWebKit(page.context(), browserName);
	await page.addInitScript(SHELL_SCRIPT);

	const registrationStatuses: number[] = [];
	const registered = page.waitForResponse(
		(response: any) => {
			if (!response.url().includes('/v1/notifications/register-device')) return false;
			// Every attempt is recorded; a rejected early attempt is retried by the app
			// (pushNotificationService), so the flow needs one accepted registration.
			registrationStatuses.push(response.status());
			return response.status() < 300;
		},
		{ timeout: 120_000 }
	);
	await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
	await attachScreen(page, testInfo, '1-start');
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: true });
	const registration = await registered.catch((error: unknown) => {
		throw new Error(`no accepted device registration; attempts: ${JSON.stringify(registrationStatuses)}; ${String(error)}`);
	});
	await testInfo.attach('device-registration-attempts', { body: JSON.stringify(registrationStatuses), contentType: 'application/json' });
	expect(registration.status()).toBe(200);
	expect(registrationStatuses.length, 'the app retries a rejected registration at most 3 times').toBeLessThanOrEqual(4);
	const calls: string[] = await page.evaluate(() => (window as any).__shellCalls);
	expect(calls).toContain('ready');
	expect(calls).toContain('push.registration');
	await attachScreen(page, testInfo, '2-signed-in');
	await expectRootStaysPut(page, testInfo, '2b-start-screen');

	// Edge to edge (owner, build 122): the page lays out under the status bar and
	// the home indicator, and the settings panel takes the full phone width.
	expect(await page.locator('meta[name="viewport"]').getAttribute('content')).toContain('viewport-fit=cover');
	await page.getByTestId('profile-container').click();
	const settingsPanel = page.locator('[data-testid="settings-menu"].visible');
	await expect(settingsPanel).toBeVisible({ timeout: 10_000 });
	// The panel slides in: wait until it reached the left edge.
	await expect.poll(async () => (await settingsPanel.boundingBox())?.x ?? -1, { timeout: 5_000 }).toBeLessThan(1);
	const panel = await settingsPanel.boundingBox();
	expect(panel?.x ?? -1, 'the settings panel starts at the left edge').toBeLessThan(1);
	expect(panel?.width ?? 0, 'the settings panel is as wide as the phone').toBeGreaterThan(IPHONE_VIEWPORT.width - 1);
	await attachScreen(page, testInfo, '2c-settings-full-width');
	// With the menu open, its close icon sits over the profile button.
	await page.getByTestId('icon-button-close').click();
	await expect(settingsPanel).toBeHidden({ timeout: 10_000 });

	// Send and receive a reply.
	await startNewChat(page);
	await sendMessage(page, withMockMarker('Capital of Germany?', 'chat_flow_capital', 'instant'));
	const reply = page.getByTestId('message-assistant').last();
	await expect(reply).toContainText('Berlin', { timeout: 60_000 });
	await waitForChatReady(page);
	const firstChatId = await page.getByTestId('active-chat-container').getAttribute('data-current-chat-id');
	expect(firstChatId).toBeTruthy();
	await attachScreen(page, testInfo, '3-reply');
	await expectRootStaysPut(page, testInfo, '3b-chat');

	// An image embed opens full screen and closes again.
	const seeded = await page.evaluate(async () => {
		const seed = (window as Window & {
			__openmatesE2ESeedFollowupImage?: () => Promise<{ chatId: string; embedId: string }>;
		}).__openmatesE2ESeedFollowupImage;
		if (!seed) throw new Error('Followup image fixture hook unavailable');
		return seed();
	});
	await page.evaluate(({ chatId, embedId }: { chatId: string; embedId: string }) => {
		document.dispatchEvent(new CustomEvent('embedfullscreen', { detail: {
			embedId, embedType: 'app-skill-use', sourceChatId: chatId, hasChatContext: true,
		}, bubbles: true }));
	}, seeded);
	const fullscreen = page.getByTestId('embed-fullscreen-overlay');
	await expect(fullscreen).toBeVisible({ timeout: 20_000 });
	await expect(fullscreen.locator('img').first()).toBeVisible({ timeout: 20_000 });
	const box = await fullscreen.boundingBox();
	expect(box?.width ?? 0).toBeLessThanOrEqual(IPHONE_VIEWPORT.width + 1);
	await attachScreen(page, testInfo, '4-fullscreen-embed');
	await page.keyboard.press('Escape');
	await expect(fullscreen).toBeHidden({ timeout: 15_000 });

	// The chat list shows the chat, and opening it shows its reply again.
	await startNewChat(page);
	await setChatSidebarOpen(page, true);
	// The sidebar list (not the welcome screen's resume cards behind it).
	const listed = page
		.getByTestId('chat-sidebar')
		.getByTestId('chat-title')
		.filter({ hasText: 'Capital of Germany' })
		.first();
	await expect(listed).toBeVisible({ timeout: 30_000 });
	await attachScreen(page, testInfo, '5-chat-list');
	await listed.click();
	await expect(page.getByTestId('active-chat-container')).toHaveAttribute('data-current-chat-id', firstChatId, {
		timeout: 20_000
	});
	if (await page.getByTestId('sidebar-toggle').getAttribute('aria-expanded') === 'true') {
		await setChatSidebarOpen(page, false);
	}
	await expect(page.getByTestId('message-assistant').last()).toContainText('Berlin', { timeout: 30_000 });
	await attachScreen(page, testInfo, '6-reopened-chat');
});
