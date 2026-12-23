/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * The app shell kept on the device for the Apple app's web interface
 * (TASK-6546, owner report on TestFlight 118). With the iOS shell's marker and
 * message handler in place, the signed-in web app registers its service worker
 * and tells the app; the next start then loads the start document and every
 * app file from the worker on the device, with no error page. A plain browser page registers no service worker.
 */
export {};

const { test, expect } = require('./helpers/cookie-audit');
const { skipWithoutCredentials } = require('./helpers/env-guard');
const { getTestAccount } = require('./signup-flow-helpers');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
const { keepAuthCookiesOnPlainHttpWebKit } = require('./helpers/webkit-local-cookies');

const { email: TEST_EMAIL, password: TEST_PASSWORD, otpKey: TEST_OTP_KEY } = getTestAccount();

const SHELL_SCRIPT = `
  window.__shellCalls = [];
  Object.defineProperty(window, '__openmatesNativeShell', {
    value: Object.freeze({ platform: 'ios', bridgeVersion: 1 }), writable: false, configurable: false
  });
  window.webkit = { messageHandlers: { openmatesNative: { postMessage: async (message) => {
    window.__shellCalls.push(message.type === 'appShell' ? 'appShell:' + message.kept : message.type);
    if (message.type === 'push.registration') return { permission: 'denied', device_id: 'e2e-offline-start',
      environment: 'sandbox', encryption_version: 'x25519-aesgcm-v1', platform: 'apns' };
    if (message.type === 'ready') return { elapsedMS: 1 };
    return { ok: true };
  } } } };
`;

// contract-test: direct surface=gui.web assertions=apple-web-interface.shell.device-app-shell
test('web interface starts from the app files kept on the device', async ({
	page,
	browserName
}: {
	page: any;
	browserName: string;
}, testInfo: any) => {
	test.slow();
	test.setTimeout(180000);
	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);

	await page.setViewportSize({ width: 390, height: 844 });
	await keepAuthCookiesOnPlainHttpWebKit(page.context(), browserName);
	await page.addInitScript(SHELL_SCRIPT);
	await loginToTestAccount(page, undefined, undefined, { waitForEditor: true });

	await page.waitForFunction(() => (window as any).__shellCalls?.includes('appShell:true'), null, {
		timeout: 60000
	});
	const worker = await page.evaluate(async () => {
		const registration = await navigator.serviceWorker.ready;
		return registration.active?.scriptURL ?? '';
	});
	expect(worker, 'the app shell worker is registered inside the app').toMatch(/\/service-worker\.js$/);

	// The first start installs the worker; from the next start on it serves the page.
	await page.reload();
	await expect(page.getByTestId('message-editor')).toBeVisible({ timeout: 60000 });
	expect(await page.evaluate(() => !!navigator.serviceWorker.controller), 'the page is served by the worker').toBe(true);

	// The next start runs under the worker, and the start document plus every app file it
	// loads is kept on the device. (Playwright's WebKit neither reports which responses a
	// worker answered nor emulates offline for worker-controlled pages; flight mode and a
	// stopped server are proven on the iPhone build.)
	const started = Date.now();
	await page.reload();
	await expect(page.getByTestId('message-editor')).toBeVisible({ timeout: 15000 });
	const startMs = Date.now() - started;
	const kept = await page.evaluate(async () => {
		const files = performance
			.getEntriesByType('resource')
			.map((entry) => new URL(entry.name))
			.filter((url) => url.origin === location.origin && url.pathname.startsWith('/_app/immutable/'))
			.map((url) => url.pathname);
		const missing: string[] = [];
		for (const path of ['/', ...new Set(files)]) {
			if (!(await caches.match(path))) missing.push(path);
		}
		return { controlled: !!navigator.serviceWorker.controller, files: files.length, missing };
	});
	expect(kept.controlled, 'the start runs under the app shell worker').toBe(true);
	expect(kept.files, 'the start loaded app files').toBeGreaterThan(0);
	expect(kept.missing, 'app files of this start that are not kept on the device').toEqual([]);

	// A new version must be able to take over quickly: its install keeps only the start
	// files. An install that kept the whole build (about 2,000 files) took minutes on a
	// phone, never finished, and left the older version serving pages whose lazy files
	// were gone: a blank iPhone app (owner, 22 Dec, builds 126 and 127).
	const versionCache = await page.evaluate(async () => {
		const names = (await caches.keys()).filter((name) => name.startsWith('om-app-shell-'));
		const sizes = await Promise.all(names.map(async (name) => (await (await caches.open(name)).keys()).length));
		return { names: names.length, largest: Math.max(0, ...sizes) };
	});
	expect(versionCache.names, 'one app shell cache for this version').toBeGreaterThan(0);
	// A signed-in start uses about 630 files; the whole build is about 2,000.
	expect(versionCache.largest, 'files a version keeps (start files plus those used)').toBeLessThan(1200);
	await expect(page.getByText('Internal Error')).toHaveCount(0);
	testInfo.attach('device-start', {
		body: await page.screenshot({ fullPage: false }),
		contentType: 'image/png'
	});
	testInfo.annotations.push({ type: 'device-start-ms', description: String(startMs) });
	console.log(`[device-start] ${kept.files} app files kept on the device, editor visible after ${startMs} ms`);
});

// contract-test: direct surface=gui.web assertions=apple-web-interface.shell.device-app-shell
test('a browser page registers no app shell worker', async ({ page }: { page: any }) => {
	await page.goto('/');
	// The app has booted (and would have registered the worker on mount) once the editor shows.
	await expect(page.getByTestId('message-editor')).toBeVisible({ timeout: 60000 });
	const scripts = await page.evaluate(async () =>
		(await navigator.serviceWorker.getRegistrations()).map((registration) => registration.active?.scriptURL ?? '')
	);
	expect(scripts.filter((url: string) => url.endsWith('/service-worker.js'))).toEqual([]);
});
