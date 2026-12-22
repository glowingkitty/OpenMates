// Component preview proof for the call Live Activity proposal (before and after, light and dark).
// proof-audio: not_required reason=static_design_proposal_without_audio
// playwright-account: not_required reason=isolated_component_preview
import { expect, test } from '../helpers/cookie-audit';

test.use({ trace: 'retain-on-failure' });

const route = (side: 'Before' | 'After', variant: string, theme: string) =>
	`/dev/preview/ui-proposals/voice-call-live-activity/${side}?variant=${variant}&theme=${theme}&width=420&chrome=0`;

async function open(page: import('@playwright/test').Page, url: string) {
	await page.goto(url);
	const canvas = page.getByTestId('component-preview-canvas');
	await expect(canvas).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
	return canvas;
}

// contract-test: tooling
test('call Live Activity proposal shows chat, duration, mute and hang-up', async ({ page }, testInfo) => {
	test.setTimeout(180_000);
	await page.setViewportSize({ width: 460, height: 960 });
	for (const theme of ['light', 'dark']) {
		const before = await open(page, route('Before', 'default', theme));
		await expect(before.getByTestId('call-activity-before')).toBeVisible();
		await testInfo.attach(`before-${theme}`, { body: await before.screenshot(), contentType: 'image/png' });

		const after = await open(page, route('After', 'default', theme));
		const lock = after.getByTestId('call-activity-lock');
		await expect(lock.getByText('Kitchen renovation')).toBeVisible();
		await expect(lock.getByText(/Call · \d+:\d\d/)).toBeVisible();
		await expect(after.getByTestId('call-activity-large-mute')).toHaveAttribute('aria-pressed', 'false');
		await expect(after.getByTestId('call-activity-large-hangup')).toBeVisible();
		await expect(after.getByTestId('call-activity-compact')).toBeVisible();
		await expect(after.getByTestId('call-activity-expanded').getByText('Kitchen renovation')).toBeVisible();
		await testInfo.attach(`after-${theme}`, { body: await after.screenshot(), contentType: 'image/png' });

		await after.getByTestId('call-activity-large-mute').click();
		await expect(after.getByTestId('call-activity-small-mute')).toHaveAttribute('aria-pressed', 'true');
		await expect(lock.getByText(/Muted · \d+:\d\d/)).toBeVisible();
		await testInfo.attach(`after-muted-${theme}`, { body: await after.screenshot(), contentType: 'image/png' });

		await after.getByTestId('call-activity-small-hangup').click();
		await expect(after.getByTestId('call-activity-ended')).toBeVisible();
		await expect(after.getByTestId('call-activity-lock')).toHaveCount(0);
	}
	const muted = await open(page, route('After', 'muted', 'light'));
	await expect(muted.getByTestId('call-activity-large-mute')).toHaveAttribute('aria-pressed', 'true');
});
