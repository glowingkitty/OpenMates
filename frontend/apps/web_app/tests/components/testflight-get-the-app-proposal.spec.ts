// contract-test-file: tooling
import { expect, test } from '../helpers/cookie-audit';

// playwright-account: not_required reason=isolated_component_preview
const ROUTE = '/dev/preview/ui-proposals/testflight-get-the-app/After';
const TESTFLIGHT = 'https://testflight.apple.com/join/jbHpeV9F';
test.use({ trace: 'retain-on-failure' });

// The preview canvas pads 32px per side, so a 439px viewport gives the board a 375px phone width.
for (const { width, theme } of [{ width: 439, theme: 'light' }, { width: 1024, theme: 'dark' }]) {
	test(`TestFlight proposal at ${width}px ${theme}: header, section, newsletter and both web app options`, async ({ page }, testInfo) => {
		await page.setViewportSize({ width, height: 900 });
		await page.goto(`${ROUTE}?theme=${theme}&width=${width}&chrome=0`);
		await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
		const headers = page.getByTestId('public-site-header');
		await expect(headers).toHaveCount(2);
		const touch = headers.first();
		await expect(touch.getByTestId('landing-get-the-app')).toHaveAttribute('href', TESTFLIGHT);
		await expect(touch.getByTestId('landing-open-web-app')).toBeVisible();
		const linkBox = (await touch.getByTestId('landing-open-web-app').boundingBox())!;
		const pillBox = (await touch.getByTestId('landing-get-the-app').boundingBox())!;
		expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(pillBox.x + 1);
		await expect(headers.nth(1).getByTestId('landing-get-the-app')).toHaveCount(0);
		await expect(page.getByTestId('landing-testflight-link')).toHaveAttribute('href', TESTFLIGHT);
		await expect(page.getByTestId('landing-get-the-app-section')).toContainText('TestFlight');
		await expect(page.getByTestId('landing-newsletter')).not.toContainText('Apple app beta');
		await expect(page.getByText('Try the OpenMates app for iPhone & iPad (beta)')).toBeVisible();
		await expect(page.getByTestId('start-screen-app-card')).toBeVisible();
		await expect(page.getByTestId('testflight-rules-note')).toBeVisible();
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
		// Every part fits the viewport: no clipped header actions or section text.
		const board = page.getByTestId('proposal-board');
		const boardBox = (await board.boundingBox())!;
		expect(boardBox.width).toBeLessThanOrEqual(width + 1);
		for (const id of ['landing-get-the-app', 'landing-testflight-link', 'start-screen-app-card-dismiss']) {
			const box = (await page.getByTestId(id).first().boundingBox())!;
			expect(box.x + box.width).toBeLessThanOrEqual(boardBox.x + boardBox.width + 1);
		}
		// The unchanged header keeps its existing viewport-based phone rules, so only the new variant is measured here.
		expect(await touch.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
		// The preview canvas clips anything below the first viewport, so grow the window to the whole board
		// and require the lower parts (newsletter, notice, card) to be really on screen before capturing.
		const boardHeight = await board.evaluate(element => Math.ceil(element.getBoundingClientRect().bottom + 64));
		await page.setViewportSize({ width, height: boardHeight });
		for (const id of ['landing-newsletter', 'start-screen-app-card']) {
			await expect(page.getByTestId(id)).toBeInViewport();
		}
		// Lower parts must fit the board too: email field, the notice's close button and the card.
		const fullBox = (await board.boundingBox())!;
		for (const id of ['newsletter-email', 'notification-dismiss', 'notification-action', 'start-screen-app-card-dismiss']) {
			const box = (await page.getByTestId(id).first().boundingBox())!;
			expect(box.x + box.width, id).toBeLessThanOrEqual(fullBox.x + fullBox.width + 1);
		}
		// Nothing in the notice or the card is cut off with an ellipsis.
		for (const id of ['notification', 'start-screen-app-card']) {
			const clipped = await page.getByTestId(id).first().evaluate(root => [...root.querySelectorAll('*')].some(node => node.children.length === 0 && node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).textOverflow === 'ellipsis'));
			expect(clipped, id).toBe(false);
		}
		await expect(page.getByText('Try the OpenMates app for iPhone & iPad (beta)')).toBeInViewport();
		await testInfo.attach(`testflight-proposal-${width}`, { body: await board.screenshot({ path: testInfo.outputPath(`testflight-proposal-${width}.png`) }), contentType: 'image/png' });
	});
}
