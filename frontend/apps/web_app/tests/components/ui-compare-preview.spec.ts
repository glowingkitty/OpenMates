import { expect, test } from '../helpers/cookie-audit';

// playwright-account: not_required reason=isolated_component_preview
// CI warm-up visits the first preview route named here; it must be a component page.
const WARMUP_ROUTE = '/dev/preview/projects/ProjectFolderPreview';
const COMPONENT = WARMUP_ROUTE.replace('/dev/preview/', '');
// Owner UI approval rule (6 Dec 2026): the compare page shows the current
// component and the proposal side by side with realistic fixture data.
test.use({ trace: 'retain-on-failure' });

// contract-test: tooling
test('shows before and after of a component side by side with fixture data', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 1400, height: 900 });
	const params = new URLSearchParams({
		before: COMPONENT,
		after: COMPONENT,
		afterVariant: 'chatReplyProposal',
		title: 'Projects folder tile in a coding reply',
		width: '520'
	});
	await page.goto(`/dev/preview/compare/adhoc?${params.toString()}`);
	await expect(page.getByTestId('ui-compare-title')).toHaveText('Projects folder tile in a coding reply');
	const before = page.getByTestId('ui-compare-before');
	const after = page.getByTestId('ui-compare-after');
	await expect(before).toContainText('Before');
	await expect(after).toContainText('After');
	const beforeFrame = page.frameLocator('[data-testid="ui-compare-before"] iframe');
	const afterFrame = page.frameLocator('[data-testid="ui-compare-after"] iframe');
	for (const frame of [beforeFrame, afterFrame]) {
		await expect(frame.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', {
			timeout: 30_000
		});
		await expect(frame.getByTestId('embed-preview')).toBeVisible();
	}
	// Same component, different realistic data: the workspace "src" folder before, a reply's Project after.
	await expect(beforeFrame.getByTestId('embed-preview')).toContainText('src');
	await expect(afterFrame.getByTestId('embed-preview')).toContainText('Workout log');
	// Nothing of the component is clipped by its frame.
	const afterCard = afterFrame.getByTestId('embed-preview');
	expect(
		await afterCard.evaluate(
			(element) =>
				element.getBoundingClientRect().right <= window.innerWidth &&
				document.documentElement.scrollWidth <= window.innerWidth
		)
	).toBe(true);
	const beforeBox = await before.boundingBox();
	const afterBox = await after.boundingBox();
	expect(beforeBox && afterBox && afterBox.x > beforeBox.x + beforeBox.width - 1).toBe(true);
	await testInfo.attach('compare-before-after-1400', {
		body: await page.getByTestId('ui-compare').screenshot(),
		contentType: 'image/png'
	});
});

// contract-test: tooling
test('a new component shows an empty before side and unknown proposals say so', async ({ page }, testInfo) => {
	await page.goto(`/dev/preview/compare/adhoc?after=${COMPONENT}`);
	await expect(page.getByTestId('ui-compare-before')).toContainText('New component');
	await expect(
		page.frameLocator('[data-testid="ui-compare-after"] iframe').getByTestId('embed-preview')
	).toBeVisible({ timeout: 30_000 });
	await testInfo.attach('compare-new-component', {
		body: await page.getByTestId('ui-compare').screenshot(),
		contentType: 'image/png'
	});
	await page.goto('/dev/preview/compare/no-such-proposal');
	await expect(page.getByTestId('ui-compare-error')).toContainText('No UI proposal named no-such-proposal');
	await page.goto('/dev/preview/compare');
	await expect(page.getByTestId('ui-compare-index')).toBeVisible();
});
