/**
 * Embed loading placeholder in the product (TASK-3650, owner-approved 19 Dec on the
 * embed-loading-placeholder compare page): the real placeholder helper holds a code
 * card slot, the real code card mounts into it later, and nothing around it moves. The
 * placeholder has one fixed card size and layout on every viewport (owner correction).
 *
 * Bare component preview.
 */
// playwright-account: not_required reason=isolated_component_preview
import { writeFileSync } from 'node:fs';
import { expect, test } from '../helpers/cookie-audit';

const ROUTE = '/dev/preview/embeds/EmbedLoadingPlaceholderHarness';
test.use({ trace: 'retain-on-failure' });

const url = (variant: string, width = 520, theme = 'light') =>
	`${ROUTE}?variant=${variant}&theme=${theme}&width=${width}&chrome=0`;

type Page = import('@playwright/test').Page;

async function ready(page: Page) {
	await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
}

async function shot(page: Page, testInfo: import('@playwright/test').TestInfo, name: string) {
	await testInfo.attach(name, {
		body: await page.getByTestId('embed-loading-harness').screenshot({ path: testInfo.outputPath(`${name}.png`) }),
		contentType: 'image/png',
	});
}

/** Slot-relative boxes of the placeholder and of the loaded card parts. */
async function geometry(page: Page) {
	return page.getByTestId('embed-loading-slot').evaluate((slot) => {
		const s = slot.getBoundingClientRect();
		const box = (el: Element | null) => {
			if (!el) return null;
			const r = el.getBoundingClientRect();
			return { x: Math.round(r.left - s.left), y: Math.round(r.top - s.top), w: Math.round(r.width), h: Math.round(r.height) };
		};
		const q = (sel: string) => slot.querySelector(sel);
		const code = q('[data-testid="embed-preview"] .code-preview code');
		const placeholder = q('[data-testid="embed-loading-placeholder"]');
		const cardEl = q('[data-testid="embed-preview"]');
		return {
			slot: { w: Math.round(s.width), h: Math.round(s.height) },
			placeholder: box(placeholder),
			placeholderCorner: box(q('[data-testid="embed-loading-placeholder-corner"]')),
			placeholderTitle: box(q('[data-testid="embed-loading-placeholder-title"]')),
			placeholderBackground: placeholder ? getComputedStyle(placeholder).backgroundColor : '',
			placeholderLines: [...slot.querySelectorAll('[data-testid="embed-loading-placeholder"] .body .line')].map(box),
			card: box(cardEl),
			cardCorner: box(q('[data-testid="embed-preview-corner"]')),
			cardTitle: box(q('[data-testid="embed-preview"] .result-identity-title span')),
			cardBackground: cardEl ? getComputedStyle(cardEl).backgroundColor : '',
			cardCode: box(code),
			cardCodeLines: code ? (code.textContent || '').split('\n').length : 0,
			lineHeight: code ? parseFloat(getComputedStyle(code).lineHeight) : 0,
		};
	});
}

const textBelowY = (page: Page) =>
	page.getByTestId('embed-loading-text-below').evaluate((el) => Math.round(el.getBoundingClientRect().top));

// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
test('the card fades in over the placeholder in the same space and no text moves', async ({ page }, testInfo) => {
	await page.goto(url('slow'));
	await ready(page);
	await expect(page.getByTestId('embed-loading-placeholder')).toBeVisible();
	const before = await geometry(page);
	const yBefore = await textBelowY(page);
	await shot(page, testInfo, 'placeholder');

	await expect(page.getByTestId('embed-loading-harness')).toHaveAttribute('data-loaded', 'true', { timeout: 10_000 });
	await expect(page.getByTestId('embed-loading-placeholder')).toHaveCount(0, { timeout: 5_000 });
	const after = await geometry(page);
	const yAfter = await textBelowY(page);
	await shot(page, testInfo, 'loaded');
	writeFileSync(testInfo.outputPath('geometry.json'), JSON.stringify({ before, after, yBefore, yAfter }, null, 2));
	await testInfo.attach('geometry', { path: testInfo.outputPath('geometry.json'), contentType: 'application/json' });

	expect(yAfter, 'text below the embed stays put').toBe(yBefore);
	expect(after.slot, 'slot keeps its size').toEqual(before.slot);
	expect(before.placeholder, 'placeholder has the card box').toEqual(after.card);
	expect(before.placeholderCorner).toEqual(after.cardCorner);
	expect(before.placeholderBackground, 'placeholder has the card surface').toBe(after.cardBackground);
	expect(Math.abs(before.placeholderTitle!.x - after.cardTitle!.x), 'title left').toBeLessThanOrEqual(2);
	// Content lines are separate thin bars on the card's code lines, not one smeared block.
	const lines = before.placeholderLines.filter((l): l is NonNullable<typeof l> => !!l);
	expect(lines.length).toBeGreaterThanOrEqual(6);
	for (const l of lines) expect(l.h, 'content line is a thin bar').toBeLessThanOrEqual(10);
	for (let i = 1; i < lines.length; i++) expect(lines[i].y - (lines[i - 1].y + lines[i - 1].h), 'gap between content lines').toBeGreaterThanOrEqual(4);
	expect(Math.abs(lines[0].x - after.cardCode!.x), 'content left').toBeLessThanOrEqual(3);
	expect(Math.abs(lines[0].y + lines[0].h / 2 - (after.cardCode!.y + after.lineHeight / 2)), 'first content line centre').toBeLessThanOrEqual(4);
	const cardBottom = after.card!.y + after.card!.h;
	const fitting = Math.min(after.cardCodeLines, Math.floor((cardBottom - after.cardCode!.y) / after.lineHeight));
	expect(fitting, 'the code card shows the whole snippet').toBeGreaterThanOrEqual(7);
});

// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
test('one fixed card size on every viewport, no mobile variant', async ({ page }, testInfo) => {
	for (const [name, viewport, width] of [
		['phone', { width: 390, height: 800 }, 360],
		['desktop', { width: 1280, height: 800 }, 900],
	] as const) {
		await page.setViewportSize(viewport);
		await page.goto(url('placeholder', width));
		await ready(page);
		const g = await geometry(page);
		expect(g.placeholder, `${name}: 300x200 card`).toMatchObject({ w: 300, h: 200 });
		await shot(page, testInfo, `placeholder-${name}`);
	}
});

// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
test('dark theme: placeholder uses the dark card surface', async ({ page }, testInfo) => {
	await page.goto(url('placeholder', 520, 'dark'));
	await ready(page);
	const placeholder = await geometry(page);
	await shot(page, testInfo, 'dark-placeholder');
	await page.goto(url('loaded', 520, 'dark'));
	await ready(page);
	const loaded = await geometry(page);
	await shot(page, testInfo, 'dark-loaded');
	expect(placeholder.placeholderBackground).toBe(loaded.cardBackground);
});
