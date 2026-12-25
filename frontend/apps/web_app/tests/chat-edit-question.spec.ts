/**
 * An earlier question that is edited and sent again: the old question and its answer go,
 * the edited question stays and gets an answer, also after a reload.
 */
import { test, expect } from './helpers/cookie-audit';
import { getTestAccount, withMockMarker } from './signup-flow-helpers';
import { skipWithoutCredentials } from './helpers/env-guard';
import { loginToTestAccount, startNewChat, sendMessage, waitForChatReady } from './helpers/chat-test-helpers';
import { openChatAfterContextSync } from './helpers/chat-hydration';

const { email, password, otpKey } = getTestAccount();

// contract-test: direct surface=gui.web assertions=message-input.send.ownership
test('an edited question replaces the old one and is answered', async ({ page }: { page: any }, testInfo: any) => {
	skipWithoutCredentials(test, email, password, otpKey);
	test.setTimeout(240_000);
	const sendErrors: string[] = [];
	const frames: string[] = [];
	page.on('console', (message: any) => {
		if (message.type() === 'error' && message.text().includes('Failed to handle message send')) sendErrors.push(message.text());
	});
	page.on('websocket', (socket: any) => {
		const note = (direction: string) => (frame: any) => {
			const type = /"type":\s*"([a-z_]+)"/.exec(String(frame.payload))?.[1];
			if (type) frames.push(`${direction} ${type}`);
		};
		socket.on('framesent', note('sent'));
		socket.on('framereceived', note('received'));
	});
	const log = (msg: string, meta?: Record<string, unknown>) => console.log(`[EDIT_QUESTION] ${msg}`, meta ?? '');
	try {
		await loginToTestAccount(page, log);
		await startNewChat(page, log);
		await sendMessage(page, withMockMarker('What is the capital?', 'chat_flow_capital'), log);
		await expect(page).toHaveURL(/chat-id=[a-zA-Z0-9-]+/, { timeout: 15_000 });
		const chatId = page.url().match(/chat-id=([a-zA-Z0-9-]+)/)![1];
		await expect(page.getByTestId('message-assistant')).toHaveCount(1, { timeout: 90_000 });
		await expect(page.getByTestId('stop-processing-button')).toBeHidden({ timeout: 60_000 });
		const idOf = (role: 'user' | 'assistant') => page.getByTestId(`message-${role}`).last()
			.locator('xpath=ancestor-or-self::*[@data-message-id][1]').getAttribute('data-message-id');
		const [oldQuestion, oldAnswer] = [await idOf('user'), await idOf('assistant')];

		const menu = page.getByTestId('message-context-menu');
		await expect(async () => {
			if (!(await menu.isVisible())) await page.getByTestId('message-user').locator('p').first().click({ button: 'right', timeout: 2_000 });
			await menu.getByRole('button', { name: /^edit$/i }).click({ timeout: 2_000 });
		}).toPass({ timeout: 45_000 });
		await page.getByTestId('message-field').click();
		await page.getByTestId('message-editor').click();
		await page.keyboard.press('ControlOrMeta+a');
		await page.keyboard.insertText(withMockMarker('And the next capital?', 'chat_flow_capital'));
		await page.getByTestId('message-field').getByTestId('composer-send-button').click();

		const expectOnlyTheEditedTurn = async () => {
			await expect(page.getByTestId('message-user')).toHaveCount(1, { timeout: 30_000 });
			await expect(page.getByTestId('message-user')).toContainText('And the next capital?');
			await expect(page.getByTestId('message-assistant')).toHaveCount(1, { timeout: 90_000 });
			expect(await idOf('user')).not.toBe(oldQuestion);
			expect(await idOf('assistant')).not.toBe(oldAnswer);
		};
		await expectOnlyTheEditedTurn();
		expect(sendErrors).toEqual([]);
		await testInfo.attach('edited-question-answered', { body: await page.screenshot(), contentType: 'image/png' });

		await expect(page.getByTestId('stop-processing-button')).toBeHidden({ timeout: 60_000 });
		await page.reload({ waitUntil: 'domcontentloaded' });
		await waitForChatReady(page, log);
		await openChatAfterContextSync(page, chatId, testInfo);
		await expectOnlyTheEditedTurn();
	} finally {
		const lastSend = await page.evaluate(() => (window as any).__openmatesLastSendDebug ?? null).catch(() => null);
		await testInfo.attach('edit-send', { body: JSON.stringify({ sendErrors, lastSend, frames: frames.slice(-120) }), contentType: 'application/json' });
	}
});
