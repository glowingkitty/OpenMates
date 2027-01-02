// playwright-account: not_required reason=public_guest_message_beginning
/* eslint-disable @typescript-eslint/no-require-imports */
import type { Page, Request } from '@playwright/test';
export {};
const { test, expect } = require('./helpers/cookie-audit');

const START = 'What is the weather in ';

/** Everything the page sends that carries the text, in an address or a body, over HTTP or a WebSocket. */
function watchForText(page: Page): string[] {
	const sent: string[] = [];
	const look = (where: string, content: string) => {
		if (/weather in|weather%20in|weather\+in/i.test(content)) sent.push(where);
	};
	page.on('request', (request: Request) => look(request.url().split('?')[0], `${request.url()} ${request.postData() ?? ''}`));
	page.on('websocket', (socket) => socket.on('framesent', (frame) => look('websocket', String(frame.payload))));
	return sent;
}

test.describe('Beginning of a message from the page of a skill', () => {
	for (const width of [1440, 390]) {
		// contract-test: direct surface=gui.web assertions=online-docs.directory.try-a-skill
		test(`a guest finds the sentence begun, finishes it, and nothing is sent at ${width}px`, async ({ page }: { page: Page }, testInfo: any) => {
			test.setTimeout(90000);
			await page.setViewportSize({ width, height: 900 });
			const sent = watchForText(page);
			await page.goto(`/#new-message=${encodeURIComponent(START)}`);

			const editor = page.getByTestId('message-editor').locator('[contenteditable="true"]').first();
			await expect(editor).toContainText(START.trim(), { timeout: 30000 });
			await expect(page.getByTestId('starter-hint')).toHaveText('Finish the sentence, or tap the microphone and say it.');
			await expect(editor).toBeFocused();
			await testInfo.attach(`begun-${width}`, { body: await page.screenshot(), contentType: 'image/png' });

			// No click first: the cursor already stands behind the space.
			await page.keyboard.type('Berlin');
			await expect.poll(() => editor.evaluate((node: HTMLElement) => node.textContent?.replace(/\u00a0/g, ' '))).toBe(`${START}Berlin`);

			// Longer than the delay of a link that sends by itself.
			// playwright-determinism: allow (nothing may be sent later either, so there is nothing to wait for)
			await page.waitForTimeout(3000);
			await expect(page.getByTestId('message-user')).toHaveCount(0);
			expect(sent).toEqual([]);

			await page.keyboard.press('ControlOrMeta+A');
			await page.keyboard.press('Backspace');
			await expect(page.getByTestId('starter-hint')).toHaveCount(0);
		});
	}
});
