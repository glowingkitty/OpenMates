/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens without sound
/**
 * Timeline interface (/dev/timeline): Settings. The profile button opens it, every row leads
 * somewhere, a choice is really saved, and a choice the server refuses is not shown as saved.
 * Then its screens in Safari's engine at iPhone, iPad and laptop size, light and dark.
 */
export {};
import type { Browser, ConsoleMessage, Page } from '@playwright/test';
import type { EverydayChat } from './helpers/everyday-chats';

const { randomUUID } = require('node:crypto');
const { webkit } = require('@playwright/test');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');
const { createIsolatedBrowserContext, declareTestState, loginToTestAccount } = require('../helpers/chat-test-helpers');
const { keepAuthCookiesOnPlainHttpWebKit } = require('../helpers/webkit-local-cookies');
const { deriveApiUrl } = require('../helpers/cli-test-helpers');
const { EVERYDAY_CHATS } = require('./helpers/everyday-chats');
const { storeFinishedChats } = require('./helpers/store-finished-chats');
const { cutContent } = require('./helpers/cut-content');
const { attachShot, openTimeline } = require('./helpers/shoot-state');

const { email, password, otpKey } = getTestAccount();
const SAVE = '**/v1/settings/ai-model-defaults';

/** Failures the pages report themselves, with their reason, into the log of the run. */
function logFailures(page: Page, device: string): void {
	page.on('console', (message: ConsoleMessage) => {
		if (message.type() === 'error' && message.text().includes('[timeline')) console.log(`[page error] ${device}: ${message.text().slice(0, 400)}`);
	});
}

async function expectNoSideScroll(page: Page): Promise<void> {
	const wide = await page.evaluate(() => {
		const inside = [...document.querySelectorAll('.tl-set')].map((el) => el.scrollWidth - el.clientWidth);
		return Math.max(document.documentElement.scrollWidth - window.innerWidth, ...inside);
	});
	expect(wide).toBeLessThanOrEqual(0);
}

test.describe.configure({ retries: 0 });
test.beforeAll(() => ensureIsolatedRecoveryEpoch('timeline/timeline-settings.spec.ts'));

// contract-test: tooling
test('timeline: Settings opens from the picture, saves for real and says when it could not', async ({ page }: { page: Page }) => {
	test.setTimeout(19 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(page);
	logFailures(page, 'chromium');

	await test.step('the picture top right opens Settings, a card opens its page, back goes up', async () => {
		await page.setViewportSize({ width: 390, height: 844 });
		await openTimeline(page, 'view=timeline', 'tl-top');
		await page.getByTestId('tl-profile').click();
		await expect(page.getByTestId('tl-settings')).toBeVisible();
		await page.locator('[data-testid="tl-set-card"][data-card="interface"]').click();
		await expect(page.getByTestId('tl-settings-page')).toHaveAttribute('data-page', 'interface');
		await expect(page.getByTestId('tl-title')).toHaveText('Look');
		await page.getByTestId('tl-set-language').click();
		await expect(page.getByTestId('tl-settings-page')).toHaveAttribute('data-page', 'interface/language');
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-settings-page')).toHaveAttribute('data-page', 'interface');
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-set-search')).toBeVisible();
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-ready')).toHaveAttribute('data-view', 'timeline');
	});

	await test.step('on a laptop the start page stays beside the page, and back leaves Settings', async () => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await openTimeline(page, 'view=settings&set=ai', 'tl-settings');
		await expect(page.getByTestId('tl-title')).toHaveText('Settings');
		await expect(page.locator('[data-testid="tl-set-card"][data-card="ai"]')).toHaveAttribute('aria-current', 'true');
		await expect(page.getByTestId('tl-back-label')).toHaveText('Timeline');
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-ready')).toHaveAttribute('data-view', 'timeline');
		await page.setViewportSize({ width: 390, height: 844 });
	});

	await test.step('search finds a page by an everyday word', async () => {
		await openTimeline(page, 'view=settings', 'tl-settings');
		await page.getByTestId('tl-set-search').fill('dark');
		await page.getByTestId('tl-set-hit').first().click();
		await expect(page.getByTestId('tl-settings-page')).toHaveAttribute('data-page', 'interface');
	});

	await test.step('the start page shows every part that works, in the order of the drawing', async () => {
		await openTimeline(page, 'view=settings', 'tl-settings');
		const cards = page.getByTestId('tl-set-card');
		await expect.poll(() => cards.evaluateAll((all) => all.map((card) => card.getAttribute('data-card')))).toEqual(
			['ai', 'interface', 'privacy']
		);
		// The row carries the name of the page it opens.
		await expect(page.getByTestId('tl-set-own')).toHaveText('On its own');
	});

	await test.step('the former address of "On its own" opens its page in Settings', async () => {
		await openTimeline(page, 'view=own', 'tl-settings');
		await expect(page.getByTestId('tl-settings-page')).toHaveAttribute('data-page', 'own');
		await expect(page.getByTestId('tl-title')).toHaveText('On its own');
		await expect(page.getByTestId('tl-own-loading')).toHaveCount(0, { timeout: 60_000 });
		await expect(page.getByTestId('tl-own-error')).toHaveCount(0);
		// Whether code may run in the cloud cannot be read here, so nothing about it is claimed.
		await expect(page.getByTestId('tl-own-code')).toHaveCount(0);
	});

	await test.step('hiding personal data is really switched off, the example shows it, and it stays', async () => {
		await openTimeline(page, 'view=settings&set=privacy', 'tl-settings');
		const hide = page.getByTestId('tl-set-hide-switch');
		await expect(hide).toBeChecked({ timeout: 60_000 });
		await expect(page.getByTestId('tl-set-ai-reads')).toContainText('NAME');
		// The app's own style for `mark` made these words see-through.
		const seeThrough = await page.getByTestId('tl-settings-page').locator('mark').evaluateAll((marks: Element[]) => marks.filter((m) => /, 0\)$|transparent/.test(getComputedStyle(m).webkitTextFillColor)).length);
		expect(seeThrough, 'words of the example that cannot be read').toBe(0);
		await hide.click();
		await expect(hide).not.toBeChecked();
		await expect(page.getByTestId('tl-set-ai-reads')).not.toContainText('NAME');
		await expect(hide).toBeEnabled();
		await openTimeline(page, 'view=settings&set=privacy', 'tl-settings');
		await expect(hide).not.toBeChecked({ timeout: 60_000 });
		await hide.click();
		await expect(hide).toBeChecked();
		await expect(hide).toBeEnabled();
	});

	await test.step('the location choice is really kept', async () => {
		const rough = page.getByTestId('tl-set-rough-switch');
		await expect(rough).toBeChecked();
		await rough.click();
		await expect(rough).toBeEnabled();
		await expect(page.getByTestId('tl-set-rough').getByRole('alert')).toHaveCount(0);
		await openTimeline(page, 'view=settings&set=privacy', 'tl-settings');
		await expect(rough).not.toBeChecked({ timeout: 60_000 });
		await rough.click();
		await expect(rough).toBeChecked();
		await expect(rough).toBeEnabled();
	});

	await test.step('only "All other settings" leads into the current app', async () => {
		const away = /^tl-set-(hide-(name|address|birthday|custom)|delete-chats|logs|policy|teams|mates|shared|projects)$/;
		await expect(page.getByTestId(away)).toHaveCount(0);
		// A page that is not whole here yet has no address, no card and no hit: the start page stands there.
		for (const hidden of ['account', 'settings_memories', 'apps']) {
			await openTimeline(page, `view=settings&set=${hidden}`, 'tl-settings');
			await expect(page.getByTestId('tl-set-search')).toBeVisible();
			await expect(page.getByTestId('tl-settings-page')).toHaveCount(0);
			await expect(page.getByTestId(away)).toHaveCount(0);
		}
		await page.getByTestId('tl-set-search').fill('passkey');
		await expect(page.getByTestId('tl-set-search-none')).toBeVisible();
	});

	await test.step('dark mode applies at once and stays', async () => {
		await openTimeline(page, 'view=settings&set=interface', 'tl-settings');
		await page.getByTestId('tl-set-theme-dark').click();
		await expect(page.getByTestId('tl-ready')).toHaveAttribute('data-theme', 'dark');
		await openTimeline(page, 'view=settings&set=interface', 'tl-settings');
		await expect(page.getByTestId('tl-set-theme-dark')).toHaveAttribute('aria-pressed', 'true');
		await page.getByTestId('tl-set-theme-auto').click();
	});

	await test.step('a refused save says so and the switch keeps its real state', async () => {
		await openTimeline(page, 'view=settings&set=ai', 'tl-settings');
		const toggle = page.getByTestId('tl-set-followup-switch');
		await expect(toggle).toBeChecked();
		await page.route(SAVE, (route) => route.fulfill({ status: 503, body: '{}' }));
		await toggle.click();
		await expect(page.getByTestId('tl-set-followup').getByRole('alert')).toBeVisible();
		await expect(toggle).toBeChecked();
		await page.unroute(SAVE);
	});

	await test.step('a saved switch is still off after a reload', async () => {
		const saved = page.waitForResponse((r) => r.url().includes('/v1/settings/ai-model-defaults') && r.request().method() === 'POST');
		await page.getByTestId('tl-set-followup-switch').click();
		expect((await saved).status()).toBe(200);
		await openTimeline(page, 'view=settings&set=ai', 'tl-settings');
		await expect(page.getByTestId('tl-set-followup-switch')).not.toBeChecked();
	});

	await test.step('all other settings open in the current app, and back returns to Settings here', async () => {
		await openTimeline(page, 'view=settings', 'tl-settings');
		await page.getByTestId('tl-set-others').click();
		await expect(page.getByTestId('settings-menu')).toBeVisible({ timeout: 60_000 });
		await page.goBack();
		await expect(page.getByTestId('tl-set-search')).toBeVisible({ timeout: 60_000 });
	});

	await test.step('the account gets a name and everyday chats, for the pictures', async () => {
		const named = await page.evaluate(async (url: string) => {
			const answer = await fetch(url, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				credentials: 'include',
				body: JSON.stringify({ username: 'Mia' })
			});
			return answer.status;
		}, `${process.env.PLAYWRIGHT_TEST_API_URL || deriveApiUrl(page.url())}/v1/settings/user/username`);
		expect(named).toBe(200);
		// Six are enough here; one minute apart, so the same three are always the newest.
		const now = Math.floor(Date.now() / 1000);
		const six = (EVERYDAY_CHATS as EverydayChat[]).filter((chat) => chat.answer).slice(0, 6);
		await storeFinishedChats(page, six.map((chat, i) => ({ ...chat, id: randomUUID(), at: now - (6 - i) * 60, embeds: [] })));
	});

	// ── Safari's engine ──
	const safari: Browser = await webkit.launch({ args: [] });
	try {
		const signedIn = async (width: number, height: number, touch: boolean) => {
			const state = declareTestState({
				auth: 'fresh login with the same test account',
				browserStorage: 'fresh',
				account: 'disposable isolated test account',
				chat: 'everyday chats of the shared seed',
				notifications: 'none',
				securityReminders: 'none'
			});
			const context = await createIsolatedBrowserContext(safari, state, { viewport: { width, height }, hasTouch: touch, isMobile: touch });
			await keepAuthCookiesOnPlainHttpWebKit(context, safari.browserType().name());
			const on: Page = await context.newPage();
			await loginToTestAccount(on);
			return { context, on };
		};
		for (const [device, width, height, touch] of [['iphone', 390, 844, true], ['ipad', 820, 1045, true], ['laptop', 1280, 800, false]] as const) {
			const { context, on } = await signedIn(width, height, touch);
			logFailures(on, device);
			for (const [name, set] of [['home', ''], ['look', 'interface'], ['language', 'interface/language'], ['ai', 'ai'], ['privacy', 'privacy'], ['own', 'own']] as const) {
				for (const theme of ['light', 'dark']) {
					await openTimeline(on, `view=settings${set ? `&set=${set}` : ''}&theme=${theme}`, 'tl-settings');
					if (set) await expect(on.getByTestId('tl-settings-page')).toHaveAttribute('data-page', set);
					// The small pages show the person's own newest cards, never the colour shapes, once there are chats.
					if (set === '' || set === 'interface') await expect(on.getByTestId('tl-set-mini').first().getByTestId('tl-card-pic')).toHaveCount(3, { timeout: 60_000 });
					await expectNoSideScroll(on);
					await attachShot(on, `${device}-settings-${name}-${theme}`);
				}
			}
			await context.close();
		}

		await test.step('a chosen font is used everywhere; without a choice nothing changes; the widest cuts nothing', async () => {
			const { context, on } = await signedIn(390, 844, true);
			await openTimeline(on, 'view=settings&set=interface', 'tl-settings');
			const widths = await on.evaluate(() => {
				const measure = (font: string) => {
					const probe = document.createElement('span');
					probe.style.cssText = `position:absolute;white-space:nowrap;font:600 20px ${font}`;
					probe.textContent = 'What I may do on my own 0123456789';
					document.querySelector('.tl-root')?.append(probe);
					const { width } = probe.getBoundingClientRect();
					probe.remove();
					return width;
				};
				return [measure('var(--tl-font)'), measure("'Lexend Deca Variable'")];
			});
			expect(widths[0]).toBeGreaterThan(0);
			expect(widths[0]).toBe(widths[1]);
			// The same page with the font line as it was before the choice counted: not one pixel differs.
			await on.evaluate(() => document.fonts.ready);
			const after: Buffer = await on.screenshot({ animations: 'disabled' });
			await on.evaluate(() =>
				(document.querySelector('.tl-root') as HTMLElement).style.setProperty('--tl-font', "'Lexend Deca Variable', 'Lexend Deca', system-ui, sans-serif")
			);
			const before: Buffer = await on.screenshot({ animations: 'disabled' });
			// The choice below has to reach the page by its own line again.
			await on.evaluate(() => (document.querySelector('.tl-root') as HTMLElement).style.removeProperty('--tl-font'));
			await test.info().attach('iphone-font-line-before', { body: before, contentType: 'image/png' });
			await test.info().attach('iphone-font-line-after', { body: after, contentType: 'image/png' });
			expect(after.equals(before), 'the page looks the same before and after').toBe(true);

			await on.getByTestId('tl-set-fonts-more').click();
			await on.getByTestId('tl-set-font-jetbrains_mono').click();
			await expect
				.poll(() => on.evaluate(() => getComputedStyle(document.querySelector('.tl-root') as Element).fontFamily))
				.toContain('JetBrains Mono');
			for (const [name, query, root] of [
				['timeline', 'view=timeline', 'tl-top'],
				['projects', 'view=projects', 'tl-projects'],
				['settings', 'view=settings', 'tl-settings'],
				['look', 'view=settings&set=interface', 'tl-settings'],
				['ai', 'view=settings&set=ai', 'tl-settings']
			] as const) {
				await openTimeline(on, `${query}&theme=light`, root);
				await on.evaluate(() => document.fonts.ready);
				await attachShot(on, `iphone-widest-font-${name}`);
				expect.soft(await cutContent(on, '.names, .kb'), `cut with the widest font: ${name}`).toEqual([]);
			}
			await context.close();
		});
	} finally {
		await safari.close();
	}
});
