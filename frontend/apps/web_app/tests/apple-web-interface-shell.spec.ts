/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * The web side of the Apple app's web interface (TASK-4146) against the real
 * isolated stack. The page runs with the marker and message handler the iOS
 * shell installs (WebShellBridge.swift); the handler here plays the app and
 * hands out a placeholder APNs registration. Proves that the signed-in web app
 * registers the installation with its own session, that logout removes it
 * before the server logout, and that the bridge is told the page is ready.
 */
export {};

const { test, expect } = require('./helpers/cookie-audit');
const { skipWithoutCredentials } = require('./helpers/env-guard');
const { getTestAccount } = require('./signup-flow-helpers');
const { loginToTestAccount, openSignupInterface } = require('./helpers/chat-test-helpers');
const { keepAuthCookiesOnPlainHttpWebKit } = require('./helpers/webkit-local-cookies');

// The app shell's service worker (TASK-6546) is not under test here; once it
// controls the page Playwright no longer routes its requests, so the WebKit
// cookie shim above would stop seeing /v1/auth/ responses.
test.use({ serviceWorkers: 'block' });

const { email: TEST_EMAIL, password: TEST_PASSWORD, otpKey: TEST_OTP_KEY } = getTestAccount();

const SHELL_SCRIPT = `
  window.__shellCalls = [];
  Object.defineProperty(window, '__openmatesNativeShell', {
    value: Object.freeze({ platform: 'ios', bridgeVersion: 1 }), writable: false, configurable: false
  });
  window.webkit = { messageHandlers: { openmatesNative: { postMessage: async (message) => {
    window.__shellCalls.push(message.type);
    console.info('[shell-call] ' + message.type);
    if (message.type === 'push.registration') {
      return {
        permission: 'granted', token: 'a'.repeat(64), device_id: 'e2e-web-interface-installation',
        environment: 'sandbox', encryption_version: 'x25519-aesgcm-v1', platform: 'apns'
      };
    }
    if (message.type === 'ready') return { elapsedMS: 1 };
    return { ok: true };
  } } } };
`;

// contract-test: direct surface=gui.web assertions=apple-web-interface.push.web-registers-device,apple-web-interface.push.logout-unregisters,apple-web-interface.storage.persistent,apple-web-interface.shell.cold-start-timeline,apple-web-interface.shell.launch-cover
test('web interface registers the app installation and removes it before logout', async ({
	page,
	browserName
}: {
	page: any;
	browserName: string;
}) => {
	test.slow();
	test.setTimeout(180000);
	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);

	const order: string[] = [];
	page.on('request', (request: any) => {
		const url = request.url();
		if (url.includes('/v1/notifications/register-device')) order.push('register');
		if (url.includes('/v1/notifications/unregister-device')) order.push('unregister');
		if (/\/auth\/logout(\?|$)/.test(url)) order.push('server-logout');
	});
	const coldStartLines: string[] = [];
	// Bridge calls across reloads (logout reloads the page).
	const shellCallLog: string[] = [];
	page.on('console', (message: any) => {
		if (message.text().startsWith('[shell-call] ')) shellCallLog.push(message.text().slice(13));
		if (message.text().startsWith('[ColdStart] cold')) coldStartLines.push(message.text());
	});
	const timingUploads: any[] = [];
	page.on('request', (request: any) => {
		if (request.url().includes('/v1/settings/apple-startup-timings') && request.method() === 'POST') {
			timingUploads.push(request.postDataJSON());
		}
	});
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
		{ timeout: 90000 }
	);
	await loginToTestAccount(page, undefined, undefined, { waitForEditor: true });
	const registration = await registered.catch((error: unknown) => {
		throw new Error(`no accepted device registration; attempts: ${JSON.stringify(registrationStatuses)}; ${String(error)}`);
	});
	expect(registrationStatuses.length, 'the app retries a rejected registration at most 3 times').toBeLessThanOrEqual(4);
	expect(registration.status(), 'the signed-in session must be allowed to register its device').toBeLessThan(300);
	const body = registration.request().postDataJSON();
	expect(body).toMatchObject({
		platform: 'apns',
		device_id: 'e2e-web-interface-installation',
		alerts_enabled: true,
		preview_enabled: true
	});

	await expect.poll(() => page.evaluate(() => (window as any).__shellCalls)).toEqual(
		expect.arrayContaining(['ready', 'theme', 'push.registration', 'startScreenShown'])
	);

	// Cold start timeline (TASK-6546): one line and one timing upload of step
	// names and milliseconds only; the CI account has no consent, so the server
	// refuses it, and the page shows nothing.
	await expect.poll(() => coldStartLines.length, { timeout: 45000 }).toBeGreaterThan(0);
	const coldLine = coldStartLines[coldStartLines.length - 1];
	for (const step of ['shell-scripts-started', 'shell-language-ready', 'shell-page-mounted', 'shell-start-screen-ready']) {
		expect(coldLine, `cold start timeline has ${step}`).toContain(`${step}=`);
	}
	await expect.poll(() => timingUploads.length, { timeout: 15000 }).toBeGreaterThan(0);
	for (const timing of timingUploads[0].timings) {
		expect(Object.keys(timing).sort()).toEqual(['elapsed_ms', 'step']);
		expect(timing.step).toMatch(/^shell-[a-z-]+$/);
	}
	await page.screenshot({ path: test.info().outputPath('web-interface-signed-in.png') });

	const settings = page.locator('[data-testid="settings-menu"].visible');
	if (!(await settings.isVisible().catch(() => false))) {
		await page.getByTestId('profile-container').click();
	}
	await expect(settings).toBeVisible({ timeout: 10000 });
	const unregistered = page.waitForResponse(
		(response: any) => response.url().includes('/v1/notifications/unregister-device'),
		{ timeout: 30000 }
	);
	await page.getByRole('menuitem', { name: /logout|abmelden/i }).click();
	const removal = await unregistered;
	expect(removal.status(), 'the device must be removed while the session is still valid').toBeLessThan(300);
	await expect(page.locator('[data-authenticated="true"]')).toHaveCount(0, { timeout: 15000 });

	await expect.poll(() => order.includes('server-logout'), { timeout: 15000 }).toBe(true);
	expect(order.indexOf('unregister')).toBeLessThan(order.indexOf('server-logout'));

	// The app's kept start screen picture shows chat titles: sign-out deletes it.
	expect(shellCallLog).toContain('signedOut');

	await page.screenshot({ path: test.info().outputPath('web-interface-after-logout.png') });
});


// contract-test: supporting surface=gui.web assertions=apple-web-interface.server.signed-out-choice
test('signed-out Apple login opens server choices and keeps the address on a native validation error', async ({ page }: { page: any }, testInfo: any) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(SHELL_SCRIPT + `
        Object.defineProperty(navigator, 'userAgent', { value: navigator.userAgent + ' OpenMatesServerPicker/1' });
        const handler = window.webkit.messageHandlers.openmatesNative;
        const post = handler.postMessage.bind(handler);
        handler.postMessage = (message) => message.type === 'server.select'
            ? Promise.resolve({ error: 'invalid_url' })
            : post(message);
    `);

    await page.goto('/');
    await openSignupInterface(page, 30000);
    await page.getByTestId('tab-login').click();
    const login = page.getByTestId('login-modal');
    const footer = login.getByTestId('iphone-server-picker-link');
    await expect(login.getByTestId('login-email-input')).toBeVisible();
    await expect(footer).toBeVisible();
    const position = await login.getByTestId('login-email-input').evaluate((input: Element) => input.getBoundingClientRect().bottom);
    expect((await footer.boundingBox())?.y).toBeGreaterThan(position);

    await footer.click();
    const sheet = page.getByRole('dialog', { name: 'Choose a server' });
    await expect(sheet.getByTestId('iphone-server-option-production')).toBeVisible();
    await expect(sheet.getByTestId('iphone-server-option-development')).toBeVisible();
    await sheet.getByTestId('iphone-server-option-custom').check();
    const address = sheet.getByRole('textbox', { name: 'Server URL' });
    await address.fill('http://mates.example.org');
    await sheet.getByRole('button', { name: 'Connect' }).click();
    await expect(sheet.getByRole('alert')).toHaveText('Enter an HTTPS server address.');
    await expect(address).toHaveValue('http://mates.example.org');
    await testInfo.attach('apple-server-selection-invalid-address', {
        body: await page.screenshot(), contentType: 'image/png'
    });
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    await expect(footer).toBeFocused();
});

// A notification tap or chat link cold-starts the app with the chat in the start URL
// (WebShellRoutes.chatFragment). Signed out, a public announcement chat must open with
// its message, never an empty chat (real-app start check, run 51384838509).
// contract-test: direct surface=gui.web assertions=apple-web-interface.shell.never-blank-start
test('signed-out cold start straight into a linked public chat shows the chat', async ({ page }: { page: any }, testInfo: any) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const consoleLines: string[] = [];
    page.on('console', (message: any) => consoleLines.push(`${message.type()}: ${message.text()}`.slice(0, 300)));
    await page.addInitScript(SHELL_SCRIPT);
    await page.goto('/#chat-id=announcements-introducing-openmates-v011');
    const title = page.getByText('Code tools, daily inspirations', { exact: false }).first();
    // The message itself must be readable, not only the chat header (an empty chat under the header was the bug).
    const body = page.getByText('OpenMates v0.11 is now live', { exact: false }).first();
    try {
        await expect(title).toBeVisible({ timeout: 30000 });
        await expect(body).toBeVisible({ timeout: 15000 });
        // Readable, not squashed: each line of the message keeps at least its font size in height.
        await expect.poll(async () => body.evaluate((el: Element) => {
            const r = el.getBoundingClientRect(); const fs = parseFloat(getComputedStyle(el).fontSize);
            return r.height >= fs;
        }), { timeout: 10000 }).toBe(true);
    } finally {
        await testInfo.attach('linked-public-chat', { body: await page.screenshot(), contentType: 'image/png' });
        await testInfo.attach('linked-public-chat-console', { body: consoleLines.join('\n'), contentType: 'text/plain' });
    }
});
