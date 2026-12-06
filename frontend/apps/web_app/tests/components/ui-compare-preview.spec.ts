import { expect, test } from '../helpers/cookie-audit';

// playwright-account: not_required reason=isolated_component_preview
// CI warm-up visits the first preview route named here; it must be a component page.
const WARMUP_ROUTE = '/dev/preview/embeds/projects/ChatProjectFolderCard';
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
		afterVariant: 'streaming',
		title: 'Folder card while a file is still streaming',
		width: '520'
	});
	await page.goto(`/dev/preview/compare/adhoc?${params.toString()}`);
	await expect(page.getByTestId('ui-compare-title')).toHaveText('Folder card while a file is still streaming');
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
		await expect(frame.getByTestId('chat-project-folder-card')).toBeVisible();
	}
	// Same component, different realistic state: 7 finished files before, 6 plus one streaming after.
	await expect(beforeFrame.getByTestId('chat-project-folder-card-title')).toContainText('7');
	await expect(afterFrame.getByTestId('chat-project-folder-card-title')).toContainText('6');
	// Nothing of the component is clipped by its frame.
	const afterCard = afterFrame.getByTestId('chat-project-folder-card-wrapper');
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
		page.frameLocator('[data-testid="ui-compare-after"] iframe').getByTestId('chat-project-folder-card')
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
