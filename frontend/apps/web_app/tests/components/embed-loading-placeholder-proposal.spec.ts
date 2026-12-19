import { writeFileSync } from 'node:fs';
import { expect, test } from '../helpers/cookie-audit';

// playwright-account: not_required reason=isolated_component_preview
// CI warm-up visits the first preview route named here; it must be a component page.
const WARMUP_ROUTE = '/dev/preview/ui-proposals/embed-loading-placeholder/After';
// UI proposal for TASK-3650 (owner requirement 19 Dec): reviewed by Marco on
// /dev/preview/compare/embed-loading-placeholder before it is built.
test.use({ trace: 'retain-on-failure' });

const url = (variant: string, width = 520, theme = 'light') =>
	`${WARMUP_ROUTE}?variant=${variant}&theme=${theme}&width=${width}&chrome=0`;

type Page = import('@playwright/test').Page;

async function ready(page: Page) {
	await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
}


/** Boxes of the placeholder parts and of the matching parts of the real card in the same slot. */
async function layoutPair(page: Page) {
	return page.getByTestId('proposal-embed-slot').first().evaluate((slot) => {
		const box = (el: Element | null) => {
			if (!el) return null;
			const r = el.getBoundingClientRect();
			const s = slot.getBoundingClientRect();
			return { x: Math.round(r.left - s.left), y: Math.round(r.top - s.top), w: Math.round(r.width), h: Math.round(r.height) };
		};
		const q = (sel: string) => slot.querySelector(sel);
		const code = q('[data-testid="embed-preview"] .code-preview code');
		const lineHeight = code ? parseFloat(getComputedStyle(code).lineHeight) : 0;
		const fade = q('[data-testid="embed-preview"] .details-section');
		return {
			placeholder: box(q('[data-testid="proposal-embed-placeholder"]')),
			card: box(q('[data-testid="embed-preview"]')),
			placeholderCorner: box(q('[data-testid="proposal-placeholder-corner"]')),
			cardCorner: box(q('[data-testid="embed-preview-corner"]')),
			placeholderTitle: box(q('[data-testid="proposal-placeholder-title"]')),
			cardTitle: box(q('[data-testid="embed-preview"] .result-identity-title span')),
			cardHeader: box(q('[data-testid="embed-result-identity"]')),
			placeholderFirstLine: box(q('[data-testid="proposal-placeholder-body"] .line')),
			cardCode: box(code),
			cardCodeClip: box(q('[data-testid="embed-preview"] .code-preview-container')),
			cardCodeLines: code ? (code.textContent || '').split('\n').length : 0,
			lineHeight,
			cardFade: fade ? getComputedStyle(fade, '::after').backgroundImage : '',
			placeholderBackground: getComputedStyle(q('[data-testid="proposal-embed-placeholder"]')!).backgroundColor,
			cardBackground: getComputedStyle(q('[data-testid="embed-preview"]')!).backgroundColor,
		};
	});
}

/** The placeholder mirrors the loaded card, so the swap moves nothing (owner feedback 19 Dec). */
function expectMirroredLayout(g: Awaited<ReturnType<typeof layoutPair>>) {
	const near = (a: number, b: number, tol: number, what: string) => expect(Math.abs(a - b), `${what}: placeholder ${a} vs card ${b}`).toBeLessThanOrEqual(tol);
	expect(g.placeholder).toEqual(g.card);
	expect(g.placeholderBackground, 'placeholder has the card surface colour').toBe(g.cardBackground);
	expect(g.placeholderCorner).toEqual(g.cardCorner);
	near(g.placeholderTitle!.x, g.cardTitle!.x, 2, 'title left');
	near(g.placeholderTitle!.y + g.placeholderTitle!.h / 2, g.cardTitle!.y + g.cardTitle!.h / 2, 4, 'title centre');
	near(g.placeholderFirstLine!.x, g.cardCode!.x, 3, 'content left');
	near(g.placeholderFirstLine!.y + g.placeholderFirstLine!.h / 2, g.cardCode!.y + g.lineHeight / 2, 4, 'first content line centre');
	expect(g.cardCode!.y - (g.cardHeader!.y + g.cardHeader!.h), 'code starts right under the header').toBeLessThanOrEqual(16);
	expect(g.cardFade, 'overflowing code fades out at the bottom').toContain('gradient');
	// Every code line that fits inside the card is shown whole, not clipped mid-line.
	const cardBottom = g.card!.y + g.card!.h;
	const fitting = Math.min(g.cardCodeLines, Math.floor((cardBottom - g.cardCode!.y) / g.lineHeight));
	expect(fitting, 'the card shows the whole snippet').toBeGreaterThanOrEqual(Math.min(g.cardCodeLines, 7));
	expect(g.cardCodeClip!.y + g.cardCodeClip!.h, 'code area runs to the card bottom').toBeGreaterThanOrEqual(g.cardCode!.y + fitting * g.lineHeight - 1);
}

const textBelowTop = (page: Page) => page.getByTestId('proposal-text-below').evaluate((el) => Math.round(el.getBoundingClientRect().top));

// contract-test: tooling
test('proposed: final-size placeholder, then the card fades in and no text moves', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 560, height: 700 });
	await page.goto(url('proposed'));
	await ready(page);
	const demo = page.getByTestId('proposal-embed-loading');
	await expect(demo).toHaveAttribute('data-loaded', 'false');
	const slot = page.getByTestId('proposal-embed-slot').first();
	expect(await slot.boundingBox()).toMatchObject({ width: 300, height: 200 });
	const before = await textBelowTop(page);
	await testInfo.attach('proposed-placeholder', { body: await demo.screenshot({ path: testInfo.outputPath('proposed-placeholder.png') }), contentType: 'image/png' });
	await expect(demo).toHaveAttribute('data-loaded', 'true', { timeout: 5_000 });
	await expect(page.getByTestId('proposal-embed-placeholder').first()).toHaveCSS('opacity', '0', { timeout: 2_000 });
	expect(await textBelowTop(page), 'text below the card stays where it was').toBe(before);
	expect(await slot.boundingBox()).toMatchObject({ width: 300, height: 200 });
	const geometry = await layoutPair(page);
	writeFileSync(testInfo.outputPath('geometry-desktop.json'), JSON.stringify(geometry, null, 2));
	await testInfo.attach('geometry-desktop.json', { path: testInfo.outputPath('geometry-desktop.json'), contentType: 'application/json' });
	expectMirroredLayout(geometry);
	await testInfo.attach('proposed-loaded', { body: await demo.screenshot({ path: testInfo.outputPath('proposed-loaded.png') }), contentType: 'image/png' });
});

// contract-test: tooling
test('current: the empty slot fills later and pushes the text down (the defect)', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 560, height: 700 });
	await page.goto(url('currentEmpty'));
	await ready(page);
	const empty = await textBelowTop(page);
	await testInfo.attach('current-empty', { body: await page.getByTestId('proposal-embed-loading').screenshot({ path: testInfo.outputPath('current-empty.png') }), contentType: 'image/png' });
	await page.goto(url('currentLoaded'));
	await ready(page);
	expect(await textBelowTop(page) - empty, 'today the card pushes the text down').toBeGreaterThan(50);
	await testInfo.attach('current-loaded', { body: await page.getByTestId('proposal-embed-loading').screenshot({ path: testInfo.outputPath('current-loaded.png') }), contentType: 'image/png' });
});

// contract-test: tooling
test('group and mobile placeholders keep the final card sizes', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 1100, height: 700 });
	await page.goto(url('placeholderGroup', 1040));
	await ready(page);
	await expect(page.getByTestId('proposal-embed-slot')).toHaveCount(3);
	for (const box of await page.getByTestId('proposal-embed-slot').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON())))
		expect(box).toMatchObject({ width: 300, height: 200 });
	await testInfo.attach('group-placeholder', { body: await page.getByTestId('proposal-embed-loading').screenshot({ path: testInfo.outputPath('group-placeholder.png') }), contentType: 'image/png' });

	await page.setViewportSize({ width: 400, height: 800 });
	await page.goto(url('placeholderMobile', 380));
	await ready(page);
	expect(await page.getByTestId('proposal-embed-slot').first().boundingBox()).toMatchObject({ width: 150, height: 290 });
	await testInfo.attach('mobile-placeholder', { body: await page.getByTestId('proposal-embed-loading').screenshot({ path: testInfo.outputPath('mobile-placeholder.png') }), contentType: 'image/png' });

	await page.goto(url('proposedMobile', 380));
	await ready(page);
	await expect(page.getByTestId('proposal-embed-loading')).toHaveAttribute('data-loaded', 'true', { timeout: 5_000 });
	const geometry = await layoutPair(page);
	writeFileSync(testInfo.outputPath('geometry-mobile.json'), JSON.stringify(geometry, null, 2));
	await testInfo.attach('geometry-mobile.json', { path: testInfo.outputPath('geometry-mobile.json'), contentType: 'application/json' });
	await testInfo.attach('mobile-loaded', { body: await page.getByTestId('proposal-embed-loading').screenshot({ path: testInfo.outputPath('mobile-loaded.png') }), contentType: 'image/png' });
	expectMirroredLayout(geometry);
});

// contract-test: tooling
test('dark theme: placeholder uses the dark card surface', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 560, height: 700 });
	await page.goto(url('proposed', 520, 'dark'));
	await ready(page);
	const demo = page.getByTestId('proposal-embed-loading');
	await testInfo.attach('dark-placeholder', { body: await demo.screenshot({ path: testInfo.outputPath('dark-placeholder.png') }), contentType: 'image/png' });
	await expect(demo).toHaveAttribute('data-loaded', 'true', { timeout: 5_000 });
	const geometry = await layoutPair(page);
	expect(geometry.placeholderBackground).toBe(geometry.cardBackground);
	await testInfo.attach('dark-loaded', { body: await demo.screenshot({ path: testInfo.outputPath('dark-loaded.png') }), contentType: 'image/png' });
});

// contract-test: tooling
test('steady states for review: placeholder and loaded card, desktop, mobile and dark', async ({ page }, testInfo) => {
	// Six preview loads in one test: give each about the budget a single-state test gets.
	test.setTimeout(120_000);
	const shots: [string, string, number, string, { width: number; height: number }][] = [
		['review-placeholder', 'placeholderOnly', 520, 'light', { width: 560, height: 700 }],
		['review-loaded', 'loaded', 520, 'light', { width: 560, height: 700 }],
		['review-mobile-placeholder', 'placeholderMobile', 380, 'light', { width: 400, height: 800 }],
		['review-mobile-loaded', 'loadedMobile', 380, 'light', { width: 400, height: 800 }],
		['review-dark-placeholder', 'placeholderOnly', 520, 'dark', { width: 560, height: 700 }],
		['review-dark-loaded', 'loaded', 520, 'dark', { width: 560, height: 700 }],
	];
	for (const [name, variant, width, theme, viewport] of shots) {
		await page.setViewportSize(viewport);
		await page.goto(url(variant, width, theme));
		await ready(page);
		const demo = page.getByTestId('proposal-embed-loading');
		await expect(demo).toHaveAttribute('data-loaded', variant.startsWith('loaded') ? 'true' : 'false');
		await expect(page.getByTestId('proposal-embed-placeholder').first()).toHaveCSS('opacity', variant.startsWith('loaded') ? '0' : '1');
		await testInfo.attach(name, { body: await demo.screenshot({ path: testInfo.outputPath(`${name}.png`) }), contentType: 'image/png' });
	}
});
