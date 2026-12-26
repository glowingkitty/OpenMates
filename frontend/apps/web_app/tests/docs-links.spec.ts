/**
 * The documentation as a program or a visitor without JavaScript gets it: every page is complete in the
 * HTML, its links lead to other pages or to one fixed version of the repository, and the same page is
 * there as plain Markdown. The clicks and the look are covered by components/docs-pages.spec.ts.
 */
import { expect, test } from './helpers/cookie-audit';

const REPOSITORY = 'https://github.com/glowingkitty/OpenMates';
const PAGES = ['/docs/use/credits', '/docs/how/encryption', '/docs/dev/first', '/docs/own/install'];

test.describe('Documentation page links', () => {
	test.use({ javaScriptEnabled: false });

	for (const address of PAGES) {
		// contract-test: direct surface=gui.web assertions=online-docs.pages.complete
		test(`${address} is complete without JavaScript, and its links lead somewhere`, async ({ page, request }) => {
			const response = await page.goto(address, { waitUntil: 'domcontentloaded' });
			expect(response?.status()).toBe(200);
			await expect(page.locator('h1').first()).toBeAttached();
			const links = await page.getByTestId('docs').locator('a[href]').evaluateAll((all) => all.map((link) => link.getAttribute('href') ?? ''));
			expect(links.filter((link) => /^\.{1,2}\//.test(link)), 'links that only work in the repository').toEqual([]);
			const code = await page.getByTestId('docs-in-code').locator('a').evaluateAll((all) => all.map((link) => link.getAttribute('href') ?? ''));
			expect(code.length).toBeGreaterThan(0);
			for (const link of code) expect(link).toMatch(new RegExp(`^${REPOSITORY}/(blob|tree)/[^/]+/.+`));
			const inside = [...new Set(links.filter((link) => link.startsWith('/docs')).map((link) => link.split('#')[0]))];
			for (const link of inside) expect((await request.get(link)).status(), link).toBe(200);
		});
	}

	// contract-test: direct surface=gui.web assertions=online-docs.pages.complete
	test('programs read the same pages as Markdown, from one index', async ({ request }) => {
		const index = await (await request.get('/docs/index.md')).text();
		for (const address of PAGES) expect(index).toContain(`${address}.md`);
		expect(await (await request.get('/docs/own/install.md')).text()).toContain('openmates server install');
	});
});
