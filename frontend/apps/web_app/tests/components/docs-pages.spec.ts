// playwright-account: not_required reason=isolated_component_preview
/* eslint-disable @typescript-eslint/no-require-imports -- Existing Playwright helpers expose CommonJS exports. */
export {};
import type { Page, TestInfo } from '@playwright/test';
const { expect, test } = require('../helpers/cookie-audit');

/** The documentation in light and dark, on a phone and on a laptop: every page opens, nothing is cut off, search, menu and copy work. */
test.setTimeout(240_000);
const SIZES = { phone: { width: 390, height: 844 }, laptop: { width: 1440, height: 900 } };
const SHOWN = ['/docs', '/docs/use', '/docs/use/credits', '/docs/how/message', '/docs/how/privatedetails', '/docs/dev/first', '/docs/own/install', '/docs/models', '/docs/apps', '/docs/apps/weather', '/docs/apps/web/search'];

async function open(page: Page, path: string, theme: 'light' | 'dark' = 'light') {
	await page.emulateMedia({ colorScheme: theme });
	await page.goto(path, { waitUntil: 'domcontentloaded' });
	await expect(page.getByTestId('docs')).toBeVisible({ timeout: 90_000 });
	await expect(page.getByTestId('docs')).toHaveAttribute('data-ready', 'true', { timeout: 90_000 });
	await page.evaluate((name: string) => document.documentElement.setAttribute('data-theme', name), theme);
	await page.evaluate(() => document.fonts.ready);
}
const tooWide = (page: Page) => page.getByTestId('docs').evaluate((element) => element.scrollWidth - element.clientWidth);

test.describe('Documentation', () => {
	for (const [size, viewport] of Object.entries(SIZES)) {
		for (const theme of ['light', 'dark'] as const) {
			// contract-test: supporting surface=gui.web assertions=online-docs.pages.readable
			test(`pages fit and can be read, ${size}, ${theme}`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
				await page.setViewportSize(viewport);
				for (const path of SHOWN) {
					await open(page, path, theme);
					await expect(page.getByTestId('docs').locator('h1').first()).toBeVisible();
					expect(await tooWide(page), `${path} is wider than the window`).toBeLessThanOrEqual(0);
					// The frame scrolls inside itself, so the whole page is only seen with a window as high as the page.
					const height = await page.getByTestId('docs').evaluate((element) => element.scrollHeight);
					await page.setViewportSize({ width: viewport.width, height: Math.max(viewport.height, height) });
					await testInfo.attach(`${size}-${theme}${path.replaceAll('/', '-')}`, { body: await page.screenshot(), contentType: 'image/png' });
					await page.setViewportSize(viewport);
				}
			});
		}
	}

	// contract-test: supporting surface=gui.web assertions=online-docs.pages.readable
	test('found details can be read, and every picture stays on its own card', async ({ page }: { page: Page }) => {
		await page.setViewportSize(SIZES.phone);
		await open(page, '/docs/how/privatedetails');
		const mark = page.getByTestId('docs-found').last();
		await expect(mark).toHaveText('anna@wolf.de');
		const colours = await mark.evaluate((element) => [getComputedStyle(element).webkitTextFillColor, getComputedStyle(element).backgroundColor]);
		expect(colours[0]).not.toBe('rgba(0, 0, 0, 0)');
		expect(colours[0]).not.toBe(colours[1]);
		for (const section of ['use', 'how']) {
			await open(page, `/docs/${section}`);
			await expect(page.getByTestId('docs-tile').first()).toBeVisible();
			const outside = await page.getByTestId('docs-tile').evaluateAll((tiles) =>
				tiles.flatMap((tile) => {
					const card = tile.getBoundingClientRect();
					return [...tile.querySelectorAll('.answer > *, .round')].map((part) => part.getBoundingClientRect()).filter((part) => part.left < card.left || part.right > card.right || part.top < card.top || part.bottom > card.bottom).map(() => tile.getAttribute('data-page'));
				})
			);
			expect(outside).toEqual([]);
		}
	});

	// contract-test: direct surface=gui.web assertions=online-docs.pages.complete
	test('every link of the menu opens its page with a picture and the day of the check', async ({ page }: { page: Page }) => {
		await page.setViewportSize(SIZES.laptop);
		await open(page, '/docs');
		const links: string[] = await page.getByTestId('docs-menu').locator('li a').evaluateAll((all) => all.map((link) => link.getAttribute('href') ?? ''));
		expect(links.length).toBeGreaterThan(35);
		for (const href of new Set(links)) {
			await page.getByTestId('docs-menu').locator(`li a[href="${href}"]`).first().click();
			await expect(page).toHaveURL(new RegExp(`${href}$`));
			await expect(page.getByTestId('docs-menu').locator(`li a[href="${href}"]`).first()).toHaveAttribute('aria-current', 'page');
			await expect(page.getByTestId('docs-menu').locator('[aria-current]')).toHaveCount(1);
			if (href === '/docs/apps') continue;
			await expect(page.getByTestId('docs-picture').locator('.art, .loop').filter({ visible: true })).toHaveCount(1);
			await expect(page.getByTestId('docs-checked')).toContainText('Last checked against the code');
			for (const link of await page.getByTestId('docs-in-code').locator('a').all()) expect(await link.getAttribute('href')).toMatch(/^https:\/\/github\.com\/glowingkitty\/OpenMates\/(blob|tree)\/[^/]+\/.+/);
		}
	});

	// contract-test: direct surface=gui.web assertions=online-docs.pages.readable
	test('three pages move on top, can be stopped, and stand still with reduced motion', async ({ page }: { page: Page }, testInfo: TestInfo) => {
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		for (const [size, theme] of [['phone', 'light'], ['laptop', 'dark']] as const) {
			await page.setViewportSize(SIZES[size]);
			for (const [href, scenes] of [['how/privatedetails', 3], ['use/memories', 4], ['use/calling', 3]] as const) {
				await open(page, `/docs/${href}`, theme);
				const loop = page.getByTestId('docs-loop');
				await expect(loop.getByTestId('docs-scene')).toHaveCount(scenes);
				await loop.click();
				await expect(loop).toHaveAttribute('aria-pressed', 'true');
				for (let at = 0; at < scenes; at++) {
					// Every scene is set to its middle, so the picture does not depend on the clock.
					await loop.evaluate((element, time) => element.getAnimations({ subtree: true }).forEach((one) => (one.currentTime = time)), at * 2000 + 1000);
					const wide = await loop.evaluate((element, index) => {
						const box = element.parentElement!.getBoundingClientRect();
						const part = element.children[index].getBoundingClientRect();
						return part.left >= box.left && part.right <= box.right && part.top >= box.top && part.bottom <= box.bottom;
					}, at);
					expect(wide, `${href} scene ${at + 1} fits on a ${size}`).toBe(true);
					await testInfo.attach(`${href.replace('/', '-')}-${size}-${theme}-${at + 1}`, { body: await page.getByTestId('docs-picture').screenshot(), contentType: 'image/png' });
				}
			}
		}
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect(page.getByTestId('docs-loop')).toBeHidden();
		await expect(page.getByTestId('docs-picture').locator('.art')).toBeVisible();
	});

	// contract-test: direct surface=gui.web assertions=online-docs.search.finds
	test('the search finds pages and skills with the keyboard alone', async ({ page }: { page: Page }) => {
		await page.setViewportSize(SIZES.phone);
		await open(page, '/docs/use');
		await page.getByTestId('docs-search-phone').click();
		const field = page.getByTestId('docs-search-field');
		await expect(field).toBeFocused();
		expect(await page.getByTestId('docs-search').evaluate((element) => element.getBoundingClientRect().right)).toBeLessThanOrEqual(SIZES.phone.width);
		await field.fill('incognito');
		await expect(page.getByTestId('docs-hit').first()).toBeVisible();
		await field.press('Enter');
		await expect(page).toHaveURL(/\/docs\/use\/private$/);
		await page.getByTestId('docs-search-phone').click();
		await page.getByTestId('docs-search-field').fill('weather');
		await expect(page.getByTestId('docs-hit').first()).toHaveAttribute('href', '/docs/apps/weather');
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('docs-search')).toHaveCount(0);
	});

	// contract-test: direct surface=gui.web assertions=online-docs.code.copy
	test('a command is copied without its prompt, and the button says so', async ({ page, context }: { page: Page; context: import('@playwright/test').BrowserContext }) => {
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		await open(page, '/docs/own/install');
		// Every command has its own button, so nobody runs the second one before the first is finished.
		for (const [place, command] of ['curl -fsSL https://openmates.org/install.sh | sh', 'openmates server install'].entries()) {
			const button = page.getByTestId('docs-copy').nth(place);
			await button.click();
			await expect(button).toHaveAttribute('data-state', 'copied');
			expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(command);
		}
	});

	// contract-test: direct surface=gui.web assertions=online-docs.apps.directory
	test('the directory finds an app, filters and shows a price', async ({ page }: { page: Page }) => {
		await open(page, '/docs/apps');
		const all = await page.getByTestId('docs-app').count();
		await page.getByTestId('docs-apps-free').click();
		await expect.poll(() => page.getByTestId('docs-app').count()).toBeLessThan(all);
		await page.getByTestId('docs-apps-search').fill('weather');
		await page.getByTestId('docs-app').first().click();
		await expect(page).toHaveURL(/\/docs\/apps\/weather$/);
		await expect(page.getByTestId('docs').locator('h1')).toHaveText('Weather');
		await expect(page.getByText(/\d+ credits?/).first()).toBeVisible();
	});

	// contract-test: direct surface=gui.web assertions=online-docs.models.words-for-a-euro
	test('the models are compared in words for 1 euro, and one unfolds', async ({ page }: { page: Page }) => {
		await page.setViewportSize(SIZES.phone);
		await open(page, '/docs/apps');
		await page.getByTestId('docs-models').click();
		await expect(page).toHaveURL(/\/docs\/models$/);
		const groups = page.getByTestId('docs-model-group');
		await expect(groups).toHaveCount(4);
		await expect(page.getByTestId('docs-models-legend').getByTestId('ai-capability-scale')).toHaveCount(4);
		const first = await groups.locator('details').count();
		const one = groups.locator('details').first();
		await expect(one.locator('summary')).toContainText(/[\d,]+\s*words/);
		await expect(one.getByText('tokens').first()).toBeHidden();
		await one.locator('summary').click();
		await expect(one.getByText('The exact price: 1 credit pays for')).toBeVisible();
		for (const side of ['Reading', 'Writing']) await expect(one.locator('dl > div').filter({ hasText: side })).toContainText(/[\d,]+\s*tokens/);
		await page.getByTestId('docs-models-all').click();
		await expect.poll(() => groups.locator('details').count()).toBeGreaterThan(first);
	});

	// contract-test: supporting surface=gui.web assertions=online-docs.apps.directory
	test('the link of the landing page goes on to apps and prices', async ({ page }: { page: Page }) => {
		await page.goto('/docs#apps');
		await expect(page).toHaveURL(/\/docs\/apps$/);
	});

	// contract-test: supporting surface=gui.web assertions=online-docs.directory.try-a-skill
	test('"Try it" opens the app with the beginning of a message behind the #', async ({ page }: { page: Page }) => {
		await open(page, '/docs/apps/weather/forecast');
		await expect(page.getByTestId('docs-try')).toHaveAttribute('href', `/#new-message=${encodeURIComponent('What is the weather in ')}`);
	});

	// contract-test: direct surface=gui.web assertions=online-docs.models.where-text-goes
	test('a model says where the text goes, and the filter leaves only the EU', async ({ page }: { page: Page }, testInfo: TestInfo) => {
		await page.setViewportSize(SIZES.phone);
		await open(page, '/docs/models');
		const model = page.locator('details[data-model="deepseek-v4.1-flash"]');
		await model.locator('summary').click();
		await expect(model.getByTestId('docs-model-goes')).toContainText('France');
		await expect(model.getByTestId('docs-model-goes')).toContainText('If France does not answer: USA');
		await expect(model.getByTestId('docs-model-policy')).toHaveText('Privacy policy of Mistral');
		await expect(model.getByTestId('docs-model-policy')).toHaveAttribute('href', /^https:\/\/legal\.mistral\.ai\//);
		await expect(page.getByTestId('docs-models-providers')).toHaveAttribute('href', '/legal/privacy#providers');
		await testInfo.attach('models-phone-one-open', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
		await page.getByTestId('docs-models-eu').click();
		await expect(model).toHaveCount(0);
		await expect(page.getByTestId('docs-models-eu-note')).toContainText('helper models in the USA');
		const rows = page.getByTestId('docs-model-group').locator('details summary');
		expect(await rows.count()).toBeGreaterThan(0);
		for (const row of await rows.all()) await expect(row).toContainText(/France|Germany/);
	});
});
