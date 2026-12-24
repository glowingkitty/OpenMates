/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * Safari's engine for the timeline pictures: iPhone, iPad and laptop as Marco sees them, and the
 * design prototype drawn by the same engine at the same size.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';

const { webkit } = require('@playwright/test');
const { createIsolatedBrowserContext, declareTestState, loginToTestAccount } = require('../../helpers/chat-test-helpers');
const { keepAuthCookiesOnPlainHttpWebKit } = require('../../helpers/webkit-local-cookies');
const { settled } = require('./settled');

export interface Device {
	name: string;
	width: number;
	height: number;
	/** Finger and mobile page rules; false = a laptop with a mouse. */
	touch: boolean;
}

export const IPHONE: Device = { name: 'iphone', width: 390, height: 844, touch: true };
export const IPAD: Device = { name: 'ipad-upright', width: 820, height: 1045, touch: true };
export const LAPTOP: Device = { name: 'laptop', width: 1280, height: 800, touch: false };

/** Every other iPad width Marco asked for, upright and on its side, and the split views. */
export const IPAD_SIZES: Device[] = [
	['ipad-mini', 744, 1133],
	['ipad-9.7', 768, 1024],
	['ipad-11', 834, 1194],
	['ipad-12.9', 1024, 1366],
	['ipad-10.9', 820, 1180]
].flatMap(([name, width, height]) => [
	{ name: `${name}-upright`, width: width as number, height: height as number, touch: true },
	{ name: `${name}-side`, width: height as number, height: width as number, touch: true }
]).concat([
	{ name: 'split-one-third', width: 375, height: 1194, touch: true },
	{ name: 'split-half', width: 590, height: 820, touch: true },
	{ name: 'split-two-thirds', width: 694, height: 1024, touch: true }
]);

const signedIn = declareTestState({
	auth: 'fresh login with the same test account',
	browserStorage: 'fresh',
	account: 'disposable isolated test account',
	chat: 'seeded chats already saved on the server, their dates set in the test database',
	notifications: 'none',
	securityReminders: 'none'
});
const prototypeState = declareTestState({
	auth: 'none',
	browserStorage: 'fresh',
	account: 'none',
	chat: 'invented content of the prototype',
	notifications: 'none',
	securityReminders: 'none'
});

export async function launchWebkit(): Promise<Browser> {
	// The shared config passes Chromium's own switches to every launch; Safari's engine refuses them.
	return webkit.launch({ args: [] });
}

/** A new device in Safari's engine, signed in through the normal login. */
export async function signedInDevice(browser: Browser, device: Device): Promise<{ context: BrowserContext; page: Page }> {
	const context: BrowserContext = await createIsolatedBrowserContext(browser, signedIn, {
		viewport: { width: device.width, height: device.height },
		hasTouch: device.touch,
		isMobile: device.touch
	});
	// Without this Safari's engine drops the login cookies on the plain-HTTP test address: signed out at the next load.
	await keepAuthCookiesOnPlainHttpWebKit(context, browser.browserType().name());
	const page = await context.newPage();
	await loginToTestAccount(page);
	return { context, page };
}

/** A page for the prototype, large enough that it draws its stage unscaled. */
export async function prototypePage(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
	const context: BrowserContext = await createIsolatedBrowserContext(browser, prototypeState, { viewport: { width: 1500, height: 1600 } });
	return { context, page: await context.newPage() };
}

/** The prototype on a device of its own size, with the same finger or mouse as the app beside it. */
export async function prototypeDevice(browser: Browser, device: Device): Promise<{ context: BrowserContext; page: Page }> {
	const context: BrowserContext = await createIsolatedBrowserContext(browser, prototypeState, {
		viewport: { width: device.width, height: device.height },
		hasTouch: device.touch,
		isMobile: device.touch
	});
	return { context, page: await context.newPage() };
}

/** True where the design has a layout for this width; for an iPad it has none, the laptop one is shown at its size. */
export const hasOwnDesign = (device: Device): boolean => device.width < 700 || device.width >= 1280;

/**
 * The prototype's start screen at the size of `device`: its phone layout below 700 px, else its
 * laptop layout. `scrolledBy` is the way up from there in screen heights, `state` a further state of
 * the drawing as its own script writes it (`S.tr=1`: the conversation is open).
 */
export async function prototypeShot(page: Page, file: string, device: Device, dark: boolean, scrolledBy: number, state = ''): Promise<Buffer> {
	await page.goto('file://' + file);
	await settled(page);
	const layout = device.width < 700 ? 'phone' : 'lap';
	await page.evaluate(`(()=>{const S=PT.S;S.dev='${layout}';S.dark=${dark ? 1 : 0};PT.setT(134);PT.draw()})()`);
	const size = await page.evaluate(
		({ width, height }) => {
			const stage = document.querySelector<HTMLElement>('#dv');
			if (!stage) throw new Error('The prototype has no stage.');
			Object.assign(stage.style, { transform: 'none', left: '0', top: '0', width: `${width}px`, height: `${height}px`, borderRadius: '0' });
			const box = stage.getBoundingClientRect();
			return [Math.round(box.width), Math.round(box.height)];
		},
		{ width: device.width, height: device.height }
	);
	if (size[0] !== device.width || size[1] !== device.height) throw new Error(`The prototype is drawn at ${size.join(' x ')}.`);
	await page.evaluate("PT.toDay('Now',0)");
	await settled(page);
	if (scrolledBy) {
		await page.evaluate((by) => {
			const list = document.querySelector<HTMLElement>('.sc.cur');
			if (!list) throw new Error('The prototype has no list to scroll.');
			list.scrollTop -= list.clientHeight * by;
		}, scrolledBy);
		await settled(page, 500);
	}
	if (state) {
		await page.evaluate(`(()=>{const S=PT.S;${state};PT.draw({keep:1})})()`);
		await settled(page, 1_000);
	}
	return page.locator('#dv').screenshot({ type: 'png' });
}
