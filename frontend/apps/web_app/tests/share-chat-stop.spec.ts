/* eslint-disable @typescript-eslint/no-require-imports */
export {};

/**
 * Stop sharing a chat, seen from both sides.
 *
 * The owner shares a chat and a visitor without an account opens the link. When the
 * owner stops sharing, the link is closed on the server: the visitor finds nothing.
 * When the server cannot confirm, the owner is told and the chat stays shared.
 */

const { test, expect, attachConsoleListeners, attachNetworkListeners, allowConsoleErrorPatterns } = require('./console-monitor');
const { createSignupLogger, getTestAccount, withMockMarker } = require('./signup-flow-helpers');
const { createIsolatedBrowserContext, declareTestState, loginToTestAccount, startNewChat, sendMessage, waitForAssistantMessage } = require('./helpers/chat-test-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');

const { email: TEST_EMAIL, password: TEST_PASSWORD, otpKey: TEST_OTP_KEY } = getTestAccount();
const VISITOR_STATE = declareTestState({
	auth: 'signed-out visitor', browserStorage: 'fresh', account: 'none',
	chat: 'the chat the owner shares in this test', notifications: 'none', securityReminders: 'none'
});
const QUESTION = 'What is the capital of Germany?';

async function openAsVisitor(browser: any, url: string, check: (page: any) => Promise<void>): Promise<void> {
	const context = await createIsolatedBrowserContext(browser, VISITOR_STATE);
	try {
		const visitor = await context.newPage();
		await visitor.goto(url, { waitUntil: 'domcontentloaded' });
		await check(visitor);
	} finally {
		await context.close();
	}
}

// contract-test: direct surface=gui.web assertions=chat-share-settings.stop-sharing-closes-link
test('a stopped link no longer opens for a visitor, and a failed stop is shown', async ({ page, browser }: { page: any; browser: any }) => {
	attachConsoleListeners(page);
	attachNetworkListeners(page);
	test.slow();
	test.setTimeout(300000);
	const log = createSignupLogger('SHARE_CHAT_STOP');
	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);

	await loginToTestAccount(page, log, async () => {});
	await startNewChat(page, log);
	await sendMessage(page, withMockMarker(QUESTION, 'chat_flow_capital', 'instant'), log, async () => {}, 'share-chat-stop');
	await waitForAssistantMessage(page, { which: 'last', logCheckpoint: log });
	await expect(page.getByTestId('chat-header-title')).not.toContainText(/processing|untitled/i, { timeout: 30000 });

	await page.getByTestId('chat-share-button').dispatchEvent('click');
	const shared = page.waitForResponse(
		(response: any) => response.url().includes('/v1/share/chat/metadata') && response.request().method() === 'POST',
		{ timeout: 90000 }
	);
	await page.getByTestId('share-generate-link').dispatchEvent('click');
	expect((await shared).ok()).toBe(true);
	await page.getByTestId('chat-settings-share-show-url').dispatchEvent('click');
	const link = (await page.getByTestId('chat-settings-share-url').textContent())?.trim() ?? '';
	expect(link).toMatch(/^https?:\/\//);

	const opens = async (visitor: any) => {
		await expect(visitor.getByTestId('message-user').filter({ hasText: QUESTION })).toBeVisible({ timeout: 60000 });
	};
	await openAsVisitor(browser, link, opens);

	// Behind the short link is the long address; the server must close both.
	const apiUrl = process.env.PLAYWRIGHT_TEST_API_URL || 'https://api.dev.openmates.org';
	const chatId = page.url().match(/chat-id=([a-zA-Z0-9-]+)/)?.[1] ?? '';
	expect(chatId).toBeTruthy();
	const serverGivesMessages = async (): Promise<boolean> => {
		const context = await createIsolatedBrowserContext(browser, VISITOR_STATE);
		try {
			const response = await context.request.get(`${apiUrl}/v1/share/chat/${chatId}/messages?limit=10`);
			if (!response.ok()) return false;
			const { messages } = await response.json();
			return (messages ?? []).some((message: any) => !String(message.message_id || '').startsWith('dummy-'));
		} finally {
			await context.close();
		}
	};
	expect(await serverGivesMessages()).toBe(true);
	log('The shared link opens for a visitor.');

	allowConsoleErrorPatterns([/Could not stop sharing: Error: Stop sharing was refused with status 500/]);
	// The server does not confirm: the owner is told and the link stays shown.
	await page.route('**/v1/share/chat/unshare', (route: any) =>
		route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ detail: 'unavailable' }) })
	);
	await page.getByTestId('chat-settings-share-stop').dispatchEvent('click');
	await expect(page.getByText(/Sharing could not be stopped/i).first()).toBeVisible({ timeout: 15000 });
	await expect(page.getByTestId('chat-settings-share-stop')).toBeVisible();
	await page.screenshot({ path: test.info().outputPath('stop-not-confirmed.png') });
	await page.unroute('**/v1/share/chat/unshare');

	await page.getByTestId('chat-settings-share-stop').dispatchEvent('click');
	await expect(page.getByTestId('chat-settings-share-stop')).toHaveCount(0, { timeout: 30000 });
	await openAsVisitor(browser, link, async (visitor) => {
		await expect(visitor.getByText(/no longer available|link is invalid|expired|not found/i).first()).toBeVisible({ timeout: 60000 });
		await expect(visitor.getByText(QUESTION)).toHaveCount(0);
		await visitor.screenshot({ path: test.info().outputPath('visitor-after-stop.png') });
	});
	expect(await serverGivesMessages()).toBe(false);
	log('The stopped link shows the visitor nothing.');
});
