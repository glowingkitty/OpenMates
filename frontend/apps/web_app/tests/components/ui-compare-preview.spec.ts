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
test('shows one Live Activity with waiting chats first and an expiring Stop confirmation', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 900, height: 1100 });
	await page.goto(liveActivitiesRoute + '?chrome=0&theme=light&width=420');
	await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
	await page.clock.install();

	const preview = page.getByTestId('live-activities-preview');
	const lock = preview.getByTestId('live-lock-screen');
	const expanded = preview.getByTestId('live-expanded');
	const compact = preview.getByTestId('live-compact');
	const minimal = preview.getByTestId('live-minimal');
	const watch = preview.getByTestId('live-watch');

	await expect(lock.getByRole('listitem')).toHaveCount(3);
	await expect(lock.getByRole('listitem').nth(0)).toContainText('Kitchen renovation');
	await expect(lock.getByRole('listitem').nth(1)).toContainText('Monthly budget');
	await expect(lock.getByRole('listitem').nth(2)).toContainText('Release notes');
	await expect(lock.getByTestId('lock-overflow')).toHaveText('+2 more');
	await expect(expanded.getByRole('listitem')).toHaveCount(2);
	await expect(expanded.getByTestId('expanded-overflow')).toHaveText('+3 more');
	await expect(compact).toHaveAccessibleName('5 running chats, 2 waiting for you · Open Running chats');
	await expect(minimal).toHaveAccessibleName('5 running chats, 2 waiting for you · Open Running chats');
	await expect(watch).toContainText('2 waiting for you');
	await expect(preview).toContainText('finished its turn with a question or choice for you, or needs your approval');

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
	const stop = lock.getByTestId('lock-stop-kitchen');
	const open = lock.getByTestId('lock-open-kitchen');
	const stopBounds = await stop.boundingBox();
	const openBounds = await open.boundingBox();
	expect(stopBounds && openBounds && stopBounds.x < openBounds.x).toBe(true);
	await testInfo.attach('combined-list-desktop', { body: await preview.screenshot(), contentType: 'image/png' });

	await stop.click();
	await expect(stop).toHaveAccessibleName('Tap again to stop Kitchen renovation');
	await expect(expanded.getByTestId('expanded-stop-kitchen')).toHaveAccessibleName('Tap again to stop Kitchen renovation');
	await expect(lock.getByTestId('lock-row-kitchen')).toContainText('Tap again to stop');
	await expect(lock.getByRole('listitem')).toHaveCount(3);
	await testInfo.attach('stop-armed', { body: await lock.screenshot(), contentType: 'image/png' });
	await page.clock.fastForward(4100);
	await expect(stop).toHaveAccessibleName('Stop Kitchen renovation');
	await expect(lock.getByTestId('lock-row-kitchen')).toBeVisible();

	await stop.click();
	await open.click();
	await expect(preview.getByRole('status')).toContainText('opens Kitchen renovation');
	await expect(stop).toHaveAccessibleName('Stop Kitchen renovation');
	await stop.click();
	await stop.click();
	await expect(lock.getByTestId('lock-row-kitchen')).toHaveCount(0);
	await expect(preview.getByRole('status')).toContainText('Kitchen renovation stopped');
	await expect(lock.getByTestId('lock-overflow')).toHaveText('+1 more');
	await expect(compact).toHaveAccessibleName('4 running chats, 1 waiting for you · Open Running chats');
	await lock.getByTestId('lock-overflow').click();
	await expect(preview.getByRole('status')).toHaveText('Preview: opens Running chats.');
});

// contract-test: tooling
test('fits the phone preview and keeps remote titles and Stop unavailable until local sync', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 390, height: 1000 });
	await page.goto(liveActivitiesRoute + '?chrome=0&theme=dark&width=326&variant=remote');
	await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
	const preview = page.getByTestId('live-activities-preview');
	const lock = preview.getByTestId('live-lock-screen');
	await expect(lock.getByRole('listitem').first()).toContainText('Chat 1');
	await expect(preview.getByText('Kitchen renovation', { exact: true })).toHaveCount(0);
	await expect(lock.getByRole('button', { name: 'Stop Chat 1' })).toBeDisabled();
	for (const panel of ['live-lock-screen', 'live-expanded', 'live-watch', 'live-minimal', 'live-compact']) {
		const bounds = await preview.getByTestId(panel).boundingBox();
		expect(bounds?.x).toBeGreaterThanOrEqual(0);
		expect(bounds && bounds.x + bounds.width).toBeLessThanOrEqual(390);
	}
	await testInfo.attach('remote-phone-dark', { body: await preview.screenshot(), contentType: 'image/png' });
	await lock.getByRole('button', { name: 'Open Chat 1' }).click();
	await expect(preview.getByRole('status')).toContainText('opens Running chats');
	await expect(lock.getByRole('button', { name: 'Open Kitchen renovation' })).toBeVisible();
	await expect(lock.getByRole('button', { name: 'Stop Kitchen renovation' })).toBeEnabled();
});
