/**
 * "Open in Project" in a code fullscreen (owner, 6 Dec): a round header button beside
 * More and Close on wide bars, the labeled "Open in Project" entry in More on narrow ones.
 */
import { expect, type Locator, type Page } from '@playwright/test';

/** Returns the visible Open in Project control, opening More first when the bar is narrow. */
export async function openInProjectControl(page: Page): Promise<Locator> {
	const bar = page.getByTestId('embed-top-bar');
	await expect(bar).toBeVisible();
	const button = bar.getByTestId('embed-open-in-project').first();
	if (await button.isVisible()) return button;
	await bar.getByRole('button', { name: 'More', exact: true }).click();
	const entry = bar.getByTestId('embed-more-menu').getByTestId('embed-open-in-project');
	await expect(entry).toBeVisible();
	return entry;
}
