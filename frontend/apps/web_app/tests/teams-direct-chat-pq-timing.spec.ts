/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
export {};
import type { Browser, Page, TestInfo } from '@playwright/test';
import { createDirectChatFixture } from './helpers/direct-chat-fixture';

const { expect, test } = require('./helpers/cookie-audit');
const { fillMessageEditor, waitForChatReady } = require('./helpers/chat-test-helpers');
const { skipIfFeaturesDisabled } = require('./helpers/env-guard');
const { getE2EDebugUrl, getTestAccount } = require('./signup-flow-helpers');

// Accounts cannot be reset between retries (same reason as teams-direct-chat.spec.ts).
test.describe.configure({ retries: 0 });

// contract-test: supporting surface=gui.web assertions=teams.direct-chat.account-key-exchange
test('times the post-quantum Direct chat steps in the shared worker wasm through real flows', async (
	{ page, browser }: { page: Page; browser: Browser }, testInfo: TestInfo
) => {
	test.setTimeout(360_000);
	const accounts = [getTestAccount(1), getTestAccount(2), getTestAccount(3)];
	test.skip(accounts.some(account => !account.email || !account.password) ||
		new Set(accounts.map(account => account.email)).size !== 3, 'Three isolated accounts required');
	await skipIfFeaturesDisabled(test, page, ['platform:teams']);
	const fixture = await createDirectChatFixture(browser, page, testInfo,
		accounts as Array<{ email: string; password: string; otpKey?: string }>);
	const { teamId, apiOrigin, alice, bob } = fixture;
	const marks: Record<string, number> = {};
	try {
		await expect.poll(async () => {
			const ownKey = await bob.page.request.get(`${apiOrigin}/v1/account/chat-encryption-key`);
			return ownKey.ok() && Boolean((await ownKey.json()).key?.pq_key_id);
		}, { timeout: 60_000 }).toBe(true);
		await alice.page.goto(getE2EDebugUrl(`/#settings/teams/${teamId}/members/${bob.userId}`));
		await expect(alice.page.getByTestId('team-member-detail')).toBeVisible();
		const created = alice.page.waitForResponse(response => response.request().method() === 'POST' &&
			new RegExp(`^/v1/teams/${teamId}/direct-chats$`).test(new URL(response.url()).pathname) && response.ok());

		// (a) Create: click until the OMDM2 envelopes were sealed (request left) and the chat is usable.
		let t0 = Date.now();
		await alice.page.getByTestId('team-member-message').click();
		const createResponse = await created;
		marks.create_request_ms = Date.now() - t0;
		const chatId = String(((await createResponse.json()).chat.id));
		expect(createResponse.request().postDataJSON().participant_key_envelopes[bob.userHash!].encrypted_chat_key_v2).toMatch(/^OMDM2\./);
		await waitForChatReady(alice.page);
		await expect(alice.page.getByTestId('direct-chat-badge')).toBeVisible();
		marks.create_usable_ms = Date.now() - t0;

		// (b) Peer opens the chat (the OMDM2 envelope is opened in bob's worker).
		t0 = Date.now();
		await bob.page.goto(getE2EDebugUrl(`/#chat-id=${encodeURIComponent(chatId)}&team-id=${encodeURIComponent(teamId)}`));
		await waitForChatReady(bob.page);
		await expect(bob.page.getByTestId('direct-chat-badge')).toBeVisible({ timeout: 30_000 });
		marks.peer_open_ms = Date.now() - t0;

		// (c) First message sent and shown.
		const line = 'Quarterly planning notes are ready for review';
		const field = alice.page.getByTestId('message-field').last();
		await fillMessageEditor(alice.page, field.getByTestId('message-editor'), line);
		t0 = Date.now();
		await field.locator('[data-action="send-message"]').click();
		await expect(alice.page.getByTestId('message-user').filter({ hasText: line })).toBeVisible({ timeout: 45_000 });
		marks.first_message_shown_ms = Date.now() - t0;

		// Worker-side PQ cost: wall-clock of the page-to-worker calls is not exposed, so the bound is
		// the whole flow; the isolated wasm costs come from the rust-wasm PQ_WASM bench.
		const line1 = `PQ_WEB ${JSON.stringify(marks)}`;
		console.log(line1);
		await testInfo.attach('pq-web-timings', { body: line1, contentType: 'text/plain' });
		testInfo.annotations.push({ type: 'PQ_WEB', description: JSON.stringify(marks) });
	} finally {
		await fixture.close();
	}
});
