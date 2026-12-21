/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * The Apple app's camera in the web interface (owner crash report after an
 * in-app photo). The page runs with the bridge the iOS shell installs (version
 * 2, WebShellBridge.swift); the handler here plays the app's camera and its
 * kept photo. Proves that a photo the app kept while iOS reloaded the page is
 * added to the composer at the next start and confirmed, and that the
 * composer's camera button uses the app's camera (no web file input) and adds
 * its photo. The photo is a synthetic 96x64 JPEG.
 */
export {};

const { test, expect } = require('./helpers/cookie-audit');
const { skipWithoutCredentials } = require('./helpers/env-guard');
const { getTestAccount } = require('./signup-flow-helpers');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
const { keepAuthCookiesOnPlainHttpWebKit } = require('./helpers/webkit-local-cookies');

test.use({ serviceWorkers: 'block' });

const { email: TEST_EMAIL, password: TEST_PASSWORD, otpKey: TEST_OTP_KEY } = getTestAccount();

const PHOTO_BASE64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCABAAGADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDAooor70+JCiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooA//9k=';

const SHELL_SCRIPT = `
  window.__shellCalls = [];
  window.__keptPhoto = null;
  Object.defineProperty(window, '__openmatesNativeShell', {
    value: Object.freeze({ platform: 'ios', bridgeVersion: 2 }), writable: false, configurable: false
  });
  const photo = (id) => ({ id, mime: 'image/jpeg', name: 'camera_' + id.slice(0, 8) + '.jpg', data: '${PHOTO_BASE64}' });
  window.webkit = { messageHandlers: { openmatesNative: { postMessage: async (message) => {
    window.__shellCalls.push(message.type === 'camera.consumed' ? 'camera.consumed:' + message.id : message.type);
    if (message.type === 'ready') return { elapsedMS: 1 };
    if (message.type === 'push.registration') return { permission: 'denied', device_id: 'e2e-camera', environment: 'sandbox', encryption_version: 'x25519-aesgcm-v1', platform: 'apns' };
    if (message.type === 'camera.pending') return window.__keptPhoto ? { photo: window.__keptPhoto } : {};
    if (message.type === 'camera.capture') return { photo: photo('22222222-2222-4222-8222-222222222222') };
    if (message.type === 'camera.consumed') { window.__keptPhoto = null; return { ok: true }; }
    return { ok: true };
  } } } };
`;

// contract-test: direct surface=gui.web assertions=apple-web-interface.shell.content-process-recovery
test('app camera photos reach the composer, also after the app restored the page', async ({
	page,
	browserName
}: {
	page: any;
	browserName: string;
}) => {
	test.slow();
	test.setTimeout(180000);
	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);
	const restoredLines: string[] = [];
	page.on('console', (message: any) => {
		if (message.text().startsWith('[WebShell] page restored')) restoredLines.push(message.text());
	});
	await keepAuthCookiesOnPlainHttpWebKit(page.context(), browserName);
	await page.addInitScript(SHELL_SCRIPT);
	await loginToTestAccount(page, undefined, undefined, { waitForEditor: true });

	const editorEmbeds = page.getByTestId('message-editor').locator('[data-testid="embed-full-width-wrapper"]');

	// The camera button: the app's camera, never the web file input.
	await page.evaluate(() => {
		const input = document.querySelector('[data-testid="message-camera-input"]') as HTMLInputElement | null;
		input?.addEventListener('click', () => (window as any).__shellCalls.push('web-file-input'));
	});
	await page.getByTestId('message-editor').click();
	await page.getByTestId('composer-attachment-menu-button').click();
	await page.getByTestId('composer-attachment-camera').click();
	await expect(editorEmbeds.first()).toBeVisible({ timeout: 20000 });
	await expect
		.poll(() => page.evaluate(() => (window as any).__shellCalls))
		.toEqual(expect.arrayContaining(['camera.capture', 'camera.consumed:22222222-2222-4222-8222-222222222222']));
	expect(await page.evaluate(() => (window as any).__shellCalls)).not.toContain('web-file-input');
	await page.screenshot({ path: test.info().outputPath('app-camera-photo-in-composer.png') });

	// Empty the composer, so the photo after the restore can only be the kept one.
	await page.getByTestId('message-editor').click();
	await page.keyboard.press('ControlOrMeta+A');
	await page.keyboard.press('Backspace');
	await expect(editorEmbeds).toHaveCount(0, { timeout: 10000 });
	// playwright-determinism: allow (the debounced draft save has no visible state)
	await page.waitForTimeout(1500);

	// A photo the app kept while iOS reloaded the page: added at the next start.
	await page.addInitScript(() => {
		(window as any).__keptPhotoNext = true;
	});
	await page.addInitScript(`
	  if (window.__keptPhotoNext) window.__keptPhoto = { id: '11111111-1111-4111-8111-111111111111', mime: 'image/jpeg', name: 'camera_11111111.jpg', data: '${PHOTO_BASE64}' };
	`);
	await page.reload();
	await expect(page.getByTestId('message-editor')).toBeVisible({ timeout: 60000 });
	await page.evaluate(() =>
		window.dispatchEvent(new CustomEvent('openmates-native-recovered', { detail: { reason: 'process_ended', count: 1 } }))
	);
	await expect
		.poll(() => page.evaluate(() => (window as any).__shellCalls), { timeout: 30000 })
		.toEqual(expect.arrayContaining(['camera.pending', 'camera.consumed:11111111-1111-4111-8111-111111111111']));
	// The restored start screen shows the composer collapsed ("[Image]"); open it.
	await page.getByTestId('message-editor').click();
	await expect(editorEmbeds).toHaveCount(1, { timeout: 20000 });
	await expect(editorEmbeds.first()).toBeVisible({ timeout: 20000 });
	expect(restoredLines.join('\n')).toContain('process_ended');
	await page.screenshot({ path: test.info().outputPath('kept-photo-after-restore.png') });
});
