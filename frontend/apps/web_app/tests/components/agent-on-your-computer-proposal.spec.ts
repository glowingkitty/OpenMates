import { expect, test } from '../helpers/cookie-audit';

// playwright-account: not_required reason=isolated_component_preview
const WARMUP_ROUTE = '/dev/preview/ui-proposals/agent-on-your-computer/After';
test.use({ trace: 'retain-on-failure' });

// contract-test: tooling
test('shows the agents of the own computer first in the model list and the question in the chat', async ({ page }, testInfo) => {
	for (const [name, width, url] of [
		['laptop', 900, `${WARMUP_ROUTE}?chrome=0&width=860`],
		['laptop-dark', 900, `${WARMUP_ROUTE}?chrome=0&width=860&theme=dark`],
		['phone', 460, `${WARMUP_ROUTE}?chrome=0&width=390`],
		['today', 900, `${WARMUP_ROUTE}?chrome=0&width=860&variant=before`]
	] as const) {
		await page.setViewportSize({ width, height: 1000 });
		await page.goto(url);
		await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
		const proposal = page.getByTestId('agent-on-your-computer-proposal');
		await expect(proposal.getByText('Claude Code')).toHaveCount(name === 'today' ? 0 : 1);
		await expect(proposal.getByRole('button', { name: 'Allow once' })).toHaveCount(name === 'today' ? 0 : 1);
		await page.screenshot({ fullPage: true, path: testInfo.outputPath(`${name}.png`) });
	}
});
