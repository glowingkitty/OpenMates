/* eslint-disable @typescript-eslint/no-require-imports */
// @privacy-promise: pii-placeholder-substitution
/**
 * Privacy protection in the Apple app's web interface (TASK-3289, design
 * approved 16 Dec). The Apple app shows the web app in a WKWebView (TASK-4146),
 * so this runs in WebKit (the CI workflow runs `apple-web-interface*` specs in
 * WebKit) at iPhone size with the marker the iOS shell installs.
 * A person types an email and a phone number: both are highlighted before
 * sending; tapping the phone highlight offers "Keep this"; the message then
 * leaves with the email replaced and the kept phone number as typed.
 */
export {};

const { expect, test } = require('./helpers/cookie-audit');
const { loginToTestAccount, startNewChat, deleteActiveChat, fillMessageEditor } = require('./helpers/chat-test-helpers');
const { keepAuthCookiesOnPlainHttpWebKit } = require('./helpers/webkit-local-cookies');
const { getE2EDebugUrl, withMockMarker, createSignupLogger, createStepScreenshotter } = require('./signup-flow-helpers');

const IPHONE_VIEWPORT = { width: 390, height: 844 };
// Synthetic contact details only.
const EMAIL = 'anna.keller@example.org';
const PHONE = '+49 151 98765432';
const MESSAGE = `Please write a short note to my landlord. Reply address ${EMAIL}, and they can call me on ${PHONE}.`;

const SHELL_SCRIPT = `
  window.__shellCalls = [];
  Object.defineProperty(window, '__openmatesNativeShell', {
    value: Object.freeze({ platform: 'ios', bridgeVersion: 1 }), writable: false, configurable: false
  });
  window.webkit = Object.assign(window.webkit || {}, { messageHandlers: { openmatesNative: { postMessage: async (message) => {
    window.__shellCalls.push(message.type);
    if (message.type === 'push.registration') {
      return {
        permission: 'granted', token: 'c'.repeat(64), device_id: 'e2e-web-interface-privacy',
        environment: 'sandbox', encryption_version: 'x25519-aesgcm-v1', platform: 'apns'
      };
    }
    if (message.type === 'ready') return { elapsedMS: 1 };
    return { ok: true };
  } } } });
`;

async function attachScreen(page: any, testInfo: any, name: string): Promise<void> {
	await testInfo.attach(name, { body: await page.screenshot(), contentType: 'image/png' });
}

// contract-test: supporting surface=gui.web assertions=pii.composer.highlight-choices,pii.composer.nothing-replaced-unseen
test('web interface on an iPhone: personal data is highlighted, Keep this is honoured, the rest is replaced', async (
	{ page, browserName }: { page: any; browserName: string },
	testInfo: any
) => {
	test.setTimeout(240_000);
	expect(process.env.E2E_USE_MOCKS, 'This flow requires committed inference fixtures').toBeTruthy();
	await page.setViewportSize(IPHONE_VIEWPORT);
	// Linux WebKit drops the API's Secure auth cookies on plain-HTTP CI; test-side only.
	await keepAuthCookiesOnPlainHttpWebKit(page.context(), browserName);
	await page.addInitScript(SHELL_SCRIPT);
	const turns: string[] = [];
	page.on('websocket', (socket: any) => {
		socket.on('framesent', ({ payload }: { payload: string }) => {
			try {
				const frame = JSON.parse(payload.toString());
				if (frame.type === 'chat_turn_admit' || frame.type === 'chat_turn_preflight') {
					const content = frame.payload?.inference_request?.message?.content;
					if (typeof content === 'string') turns.push(content);
				}
			} catch { /* Non-JSON transport frames are unrelated. */ }
		});
	});
	const log = createSignupLogger('APPLE_WEB_PRIVACY');
	const takeStepScreenshot = createStepScreenshotter(log, { filenamePrefix: 'apple-web-privacy' });

	// Same start as the iPhone flow spec: the shell's push registration completes after login.
	const registered = page.waitForResponse(
		(response: any) => response.url().includes('/v1/notifications/register-device'),
		{ timeout: 120_000 }
	);
	await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: true });
	expect((await registered).status()).toBe(200);
	await startNewChat(page);
	// Signed in: the composer offers Send, not the log-in prompt.
	await expect(page.getByText('Log in to keep chatting')).toHaveCount(0);
	const editor = page.getByTestId('message-editor').last();
	await fillMessageEditor(page, editor, withMockMarker(MESSAGE, 'pii_detection_send'));

	// Highlighted before sending.
	const email = page.locator('[data-testid="pii-highlight"][data-pii-type="EMAIL"]');
	const phone = page.locator('[data-testid="pii-highlight"][data-pii-type="PHONE"]');
	await expect(email.first()).toBeVisible({ timeout: 30_000 });
	await expect(phone.first()).toBeVisible({ timeout: 30_000 });
	expect(turns, 'nothing is sent while typing').toEqual([]);
	await attachScreen(page, testInfo, '1-highlighted-before-send');

	// Tapping (clicking) the phone highlight offers "Keep this" for this message only.
	await phone.first().click();
	await expect(page.getByTestId('pii-highlight-menu')).toBeVisible({ timeout: 10_000 });
	await attachScreen(page, testInfo, '2-highlight-menu');
	await page.getByTestId('pii-keep-this').click();
	await expect(page.getByTestId('pii-highlight-menu')).toHaveCount(0);
	await expect(phone).toHaveCount(0, { timeout: 10_000 });
	await expect(email.first()).toBeVisible();
	await attachScreen(page, testInfo, '3-phone-kept');

	await page.locator('[data-action="send-message"]').click();
	await expect.poll(() => turns.length, { timeout: 120_000, message: 'the message is sent' }).toBeGreaterThan(0);
	expect(turns[0]).not.toContain(EMAIL);
	expect(turns[0]).toMatch(/\[EMAIL_\w+\]/);
	expect(turns[0], 'the kept phone number is sent as typed').toContain('98765432');
	const userMessage = page.getByTestId('message-user').last();
	await expect(userMessage).toBeVisible({ timeout: 30_000 });
	await expect(page.getByTestId('message-assistant').last()).toBeVisible({ timeout: 60_000 });
	await attachScreen(page, testInfo, '4-sent-with-email-replaced');

	await deleteActiveChat(page, log, takeStepScreenshot, 'apple-web-privacy-cleanup');
});
