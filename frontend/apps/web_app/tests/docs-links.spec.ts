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

test.describe('Forms for the REST interface', () => {
	// contract-test: direct surface=gui.web assertions=online-docs.claims.from-code
	test('only the first part of a key is sent, and no other server is asked for the forms', async ({ page }, testInfo) => {
		const elsewhere: string[] = [];
		const sent: string[] = [];
		page.on('request', (request) => {
			if (/unpkg|jsdelivr|cdnjs/.test(request.url())) elsewhere.push(request.url());
		});
		await page.route('**/openapi.json', (route) =>
			route.fulfill({
				json: {
					openapi: '3.1.0',
					info: { title: 'Example', version: '1' },
					servers: [{ url: 'https://api.example.org' }],
					components: { securitySchemes: { 'API Key': { type: 'http', scheme: 'bearer' } } },
					security: [{ 'API Key': [] }],
					paths: { '/v1/example': { get: { operationId: 'example', responses: { 200: { description: 'OK' } } } } }
				}
			})
		);
		await page.route('https://api.example.org/**', async (route) => {
			const key = await route.request().headerValue('authorization');
			if (key) sent.push(key);
			await route.fulfill({ json: {}, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
		});
		await page.emulateMedia({ colorScheme: 'dark' });
		await page.goto('/docs/api');
		await expect(page.getByRole('heading', { name: 'API Reference' })).toHaveCSS('color', 'rgb(17, 24, 39)');
		await expect(page.getByTestId('api-forms')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
		const forms = page.locator('#swagger-container');
		await forms.getByRole('button', { name: 'Authorize' }).first().click();
		await forms.locator('.modal-ux input').fill('first-part.second-part'); // playwright-determinism: allow (Swagger UI has no test ids)
		await forms.locator('.modal-ux button[type="submit"]').click(); // playwright-determinism: allow (Swagger UI has no test ids)
		await forms.locator('.modal-ux .btn-done').click(); // playwright-determinism: allow (Swagger UI has no test ids)
		await forms.locator('.opblock-summary-control').first().click(); // playwright-determinism: allow (Swagger UI has no test ids)
		await forms.getByRole('button', { name: 'Try it out' }).click();
		await forms.getByRole('button', { name: 'Execute' }).click();
		await expect.poll(() => sent).toEqual(['Bearer first-part']);
		await testInfo.attach('forms-dark', { body: await page.screenshot(), contentType: 'image/png' });
		expect(elsewhere).toEqual([]);
	});
});
