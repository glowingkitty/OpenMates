import { expect, test } from '../helpers/cookie-audit';

// playwright-account: not_required reason=isolated_component_preview
// CI warm-up visits the first preview route named here; it must be a component page.
const liveActivitiesRoute = '/dev/preview/ui-proposals/chat-live-activities/After';
const COMPONENT = 'projects/ProjectFolderPreview';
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


// contract-test: tooling
test('shows calibrated Live Activity surfaces and previews transitions and actions', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 900, height: 1100 });
	await page.goto(liveActivitiesRoute + '?chrome=0&theme=light&width=420');
	await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
	const preview = page.getByTestId('live-activities-preview');
	const lock = preview.getByTestId('live-lock-screen');
	const expanded = preview.getByTestId('live-expanded');
	const compact = preview.getByTestId('live-compact');
	const minimal = preview.getByTestId('live-minimal');
	const watch = preview.getByTestId('live-watch');

	await expect(lock).toContainText('Kitchen renovation');
	await expect(lock).toContainText('Waiting for you');
	await expect(expanded.getByRole('button', { name: 'Open to reply' })).toBeVisible();
	await expect(compact).toBeVisible();
	await expect(minimal).toBeVisible();
	await expect(watch).toContainText('Waiting for you');
	for (const panel of [lock, expanded]) {
		const bounds = await panel.boundingBox();
		expect(bounds?.width).toBeCloseTo(371);
		expect(bounds?.height).toBeLessThanOrEqual(160);
		expect(bounds?.height).toBeGreaterThanOrEqual(84);
	}
	expect((await compact.boundingBox())?.height).toBeCloseTo(36.67, 1);
	expect((await minimal.boundingBox())?.width).toBeCloseTo(36.67, 1);
	expect((await watch.boundingBox())?.width).toBeCloseTo(152);
	expect((await watch.boundingBox())?.height).toBeCloseTo(69.5);
	await testInfo.attach('local-waiting-desktop', { body: await preview.screenshot(), contentType: 'image/png' });

	await preview.getByRole('button', { name: 'Another device' }).click();
	await expect(lock).toContainText('Chat running');
	await expect(preview.getByText('Kitchen renovation', { exact: true })).toHaveCount(0);
	await expect(lock).toContainText('Web search');
	await testInfo.attach('remote-generic', { body: await lock.screenshot(), contentType: 'image/png' });
	await lock.getByRole('button', { name: 'Open chat' }).click();
	await expect(lock).toContainText('Kitchen renovation');
	await expect(preview.getByRole('status')).toContainText('after sign-in and chat access checks');

	for (const phase of ['Thinking', 'Writing', 'Done', 'Failed']) {
		await preview.getByLabel('Chat state').selectOption({ label: phase });
		await expect(lock.getByText(phase, { exact: true })).toBeVisible();
	}
	await expect(lock.getByRole('button', { name: 'Stop' })).toHaveCount(0);
	await preview.getByLabel('Chat state').selectOption('writing');
	await lock.getByRole('button', { name: 'Stop' }).click();
	await expect(lock.getByText('Stopped', { exact: true })).toBeVisible();
	await expect(preview.getByRole('status')).toContainText('server confirmation');

	await preview.getByRole('button', { name: 'Many chats' }).click();
	await expect(lock).toContainText('3 more chats running');
	await expect(lock).toContainText('1 waiting for you');
	await expect(lock.getByRole('button', { name: 'Stop' })).toHaveCount(0);
	await lock.getByRole('button', { name: 'View chats' }).click();
	await expect(preview.getByRole('status')).toContainText('opens your running chats');
});

// contract-test: tooling
test('fits the phone preview and shows the overflow card in dark mode', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 390, height: 1000 });
	await page.goto(liveActivitiesRoute + '?chrome=0&theme=dark&width=326&variant=overflow');
	await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
	const preview = page.getByTestId('live-activities-preview');
	await expect(preview.getByTestId('live-lock-screen')).toContainText('3 more chats running');
	for (const panel of ['live-lock-screen', 'live-expanded', 'live-watch', 'live-minimal', 'live-compact']) {
		const bounds = await preview.getByTestId(panel).boundingBox();
		expect(bounds?.x).toBeGreaterThanOrEqual(0);
		expect(bounds && bounds.x + bounds.width).toBeLessThanOrEqual(390);
	}
	await testInfo.attach('overflow-phone-dark', { body: await preview.screenshot(), contentType: 'image/png' });
});
