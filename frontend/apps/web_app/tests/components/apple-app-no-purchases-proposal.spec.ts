import { expect, test } from '../helpers/cookie-audit';

// playwright-account: not_required reason=isolated_component_preview
// proof-audio: not_required reason=static settings proposal without audio
// CI warm-up visits the first preview route named here; it must be a component page.
const WARMUP_ROUTE = '/dev/preview/ui-proposals/apple-app-no-purchases/After';
// UI proposal for TASK-475 (owner decision 23 Dec): reviewed by Marco on
// /dev/preview/compare/apple-app-no-purchases before it is built.
test.use({ trace: 'retain-on-failure' });

const url = (variant: string, theme = 'light') =>
	`${WARMUP_ROUTE}?variant=${variant}&theme=${theme}&width=440&chrome=0`;

const EN = "Buying credits isn't available in this app yet. It's coming soon.";
const DE = 'Credits kannst du in dieser App noch nicht kaufen. Das kommt bald.';

const variants: Array<[string, string | null, boolean]> = [
	['current', null, true],
	['proposed', EN, true],
	['proposedPurchasePage', EN, false],
	['proposedGerman', DE, true],
];

// contract-test: tooling
test('the Apple billing proposal hides every buy entry and shows only the owner line', async ({ page }, testInfo) => {
	test.setTimeout(180_000);
	await page.setViewportSize({ width: 480, height: 640 });
	for (const [variant, notice, overview] of variants) {
		for (const theme of ['light', 'dark']) {
			await page.goto(url(variant, theme));
			const canvas = page.getByTestId('component-preview-canvas');
			await expect(canvas).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
			if (notice) {
				await expect(canvas.getByTestId('apple-purchase-unavailable')).toHaveText(notice);
				await expect(canvas.getByText('Buy credits', { exact: true })).toHaveCount(0);
				await expect(canvas.getByText('Auto top-up', { exact: true })).toHaveCount(0);
				await expect(canvas.getByText(/stripe|openmates\.org/i)).toHaveCount(0);
			} else {
				await expect(canvas.getByText('Buy credits', { exact: true })).toBeVisible();
				await expect(canvas.getByTestId('apple-purchase-unavailable')).toHaveCount(0);
			}
			if (overview) await expect(canvas.getByText('12.480')).toBeVisible();
			await testInfo.attach(`${variant}-${theme}`, { body: await canvas.screenshot(), contentType: 'image/png' });
		}
	}
});
