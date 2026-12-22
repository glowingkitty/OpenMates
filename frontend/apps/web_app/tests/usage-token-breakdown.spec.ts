/* eslint-disable @typescript-eslint/no-require-imports */
export {};

/**
 * Usage token breakdown E2E test (OPE-213, OPE-257).
 *
 * Validates that after sending a chat message, the billing usage detail view
 * displays a correct receipt-style token breakdown where:
 *   - Without app skills: system_prompt + user_input ≈ total input
 *   - With app skills: system_prompt + user_input + app_skills = total input
 *
 * Uses the &usage deep-link parameter (#settings/billing&usage) to auto-navigate
 * to the most recent usage entry's detail view.
 *
 * Bug history this test suite guards against:
 * - OPE-213: calculate_token_breakdown() was not receiving `tools` parameter in
 *   8 of 10 provider clients, causing tool definition tokens (~13K) to be missing
 *   from system_prompt_tokens. Fixed by adding tools=tools to all calls.
 * - OPE-257: Token breakdown displayed cumulative input_tokens (across all LLM
 *   iterations) alongside last-iteration-only system_prompt/user_input, making
 *   the numbers not add up. Fixed with receipt-style layout: sub-items + computed
 *   "App skills (×N)" row always sum to the total.
 *
 * REQUIRED ENV VARS:
 * - OPENMATES_TEST_ACCOUNT_EMAIL
 * - OPENMATES_TEST_ACCOUNT_PASSWORD
 * - OPENMATES_TEST_ACCOUNT_OTP_KEY
 * - PLAYWRIGHT_TEST_BASE_URL
 */

const {
	test,
	expect,
	attachConsoleListeners,
	attachNetworkListeners
} = require('./console-monitor');

const {
	createSignupLogger,
	archiveExistingScreenshots,
	createStepScreenshotter,
	getTestAccount
} = require('./signup-flow-helpers');

const {
	loginToTestAccount,
	waitForChatReady,
	startNewChat,
	sendMessage,
	deleteActiveChat
} = require('./helpers/chat-test-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');

function trailingCredits(text: string | null): number {
	const match = (text || '').match(/([\d.,]+)\s*credits/i);
	return match ? parseInt(match[1].replace(/[.,]/g, ''), 10) : 0;
}

// Default test account — needs credits for AI inference.
const {
	email: TEST_EMAIL,
	password: TEST_PASSWORD,
	otpKey: TEST_OTP_KEY
} = getTestAccount();

test.describe('Usage Token Breakdown', () => {
	test.beforeEach(async ({ page }, testInfo) => {
		skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);
		attachConsoleListeners(page, testInfo);
		attachNetworkListeners(page, testInfo);
	});

	// contract-test: direct surface=gui.web assertions=billing.usage.receipt-token-breakdown,billing.surface.semantic-parity
	test('receipt-style breakdown: sub-items sum to total input', async ({ page }) => {
		test.setTimeout(process.env.OPENMATES_USAGE_JOURNEY_E2B_CONSENT === '1' ? 300000 : 120000); // AI inference + usage fetch; the sandbox code run adds time
		const logStep = createSignupLogger('USAGE_TOKENS');
		const takeScreenshot = createStepScreenshotter(logStep, { filenamePrefix: 'usage-token-breakdown' });
		await archiveExistingScreenshots(logStep);

		// Step 1: Login
		await loginToTestAccount(page, logStep, takeScreenshot);
		await waitForChatReady(page, logStep);
		logStep('Logged in successfully');

		// Step 2: Start a new chat and send a message
		await startNewChat(page, logStep, takeScreenshot);
		logStep('Started new chat');

		// Send a simple message that triggers AI inference with tool definitions
		// The release wrapper may choose another app-skill prompt when a provider behind the default one is unavailable in the sandbox.
		// After the upload is allowed the sandbox run and the final answer take longer before usage is billed.
		const usageEntriesTimeoutMs = process.env.OPENMATES_USAGE_JOURNEY_E2B_CONSENT === '1' ? 120000 : 15000;
		const appSkillPrompt = process.env.OPENMATES_USAGE_JOURNEY_PROMPT ?? 'Find the latest OpenAI Astra news and related images.';
		await sendMessage(page, appSkillPrompt, logStep, takeScreenshot);
		if (process.env.OPENMATES_USAGE_JOURNEY_E2B_CONSENT === '1') {
			// The code skill asks once for permission to send code to the E2B sandbox; the user allows it.
			// A retry of this test reuses the account, which already allowed the upload, so no prompt appears then.
			const allowUpload = page.getByTestId('e2b-consent-allow');
			const uploadAnswered = page.getByTestId('e2b-consent-answered');
			await expect(allowUpload.or(uploadAnswered).first()).toBeVisible({ timeout: 90000 });
			if (await allowUpload.isVisible()) {
				await allowUpload.click();
				logStep('Allowed the E2B code upload');
			}
		}
		logStep('Message sent, waiting for AI response');

		// Wait for AI response to complete (final message appears)
		const aiResponse = page.getByTestId('message-assistant').last();
		await expect(aiResponse).toBeVisible({ timeout: 60000 });
		// Wait for the response to finish streaming (status becomes synced)
		await page.waitForTimeout(5000);
		logStep('AI response received');
		await takeScreenshot(page, 'ai-response-received');
		const createdChatId = page.url().match(/chat-id=([a-zA-Z0-9-]+)/)?.[1];
		expect(createdChatId, 'Expected the generated chat ID in the current URL').toBeTruthy();

		// Step 3: Navigate to billing settings via UI
		const settingsToggle = page.locator('#settings-menu-toggle');
		await expect(settingsToggle).toBeVisible({ timeout: 10000 });
		await settingsToggle.click();
		logStep('Opened settings menu');

		const settingsMenu = page.locator('[data-testid="settings-menu"].visible');
		await expect(settingsMenu).toBeVisible({ timeout: 8000 });

		// Wait for menu items to load
		await expect(
			settingsMenu.locator('[data-testid="menu-item"][role="menuitem"]').first()
		).toBeVisible({ timeout: 15000 });

		// Click billing
		const billingItem = settingsMenu
			.locator('[data-testid="menu-item"][role="menuitem"]')
			.filter({ hasText: /billing/i });
		await expect(billingItem).toBeVisible({ timeout: 10000 });
		const overviewResponsePromise = page.waitForResponse(
			(response) => response.url().includes('/v1/settings/usage/daily-overview') && response.request().method() === 'GET'
		);
		await billingItem.click();
		logStep('Navigated to Billing');
		await takeScreenshot(page, 'billing-page');

		// Wait for usage overview to load (the "Usage" section in billing).
		await expect(settingsMenu.getByTestId('usage-overview-day-heading').first()).toBeVisible({
			timeout: 15000,
		});
		const overviewResponse = await overviewResponsePromise;
		await overviewResponse.json();
		const usageApiOrigin = new URL(overviewResponse.url()).origin;
		await expect.poll(async () => {
			return page.evaluate(async ({ chatId, apiOrigin }) => {
				const response = await fetch(`${apiOrigin}/v1/settings/usage/chat-entries?chat_id=${encodeURIComponent(chatId)}&limit=100`, {
					credentials: 'include'
				});
				if (!response.ok) return false;
				if (!response.headers.get('content-type')?.includes('application/json')) return false;
				const data = await response.json().catch(() => null);
				if (!data) return false;
				return Array.isArray(data.entries) && data.entries.some((entry: { input_tokens?: number }) =>
					typeof entry.input_tokens === 'number' && entry.input_tokens > 0
				);
			}, { chatId: createdChatId, apiOrigin: usageApiOrigin });
			// chat-entries allows 30 requests a minute; poll below that so a slow charge
			// is not hidden behind 429 responses.
		}, { timeout: usageEntriesTimeoutMs, intervals: [2500] }).toBe(true);

		await settingsMenu.getByTestId('settings-tab-chats').click();
		const refreshedOverviewResponsePromise = page.waitForResponse(
			(response) => response.url().includes('/v1/settings/usage/daily-overview') && response.request().method() === 'GET'
		);
		await settingsMenu.getByTestId('settings-tab-overview').click();
		const refreshedOverviewResponse = await refreshedOverviewResponsePromise;
		const overviewData = await refreshedOverviewResponse.json();
		const chatItems = overviewData.days.flatMap((day: { items?: Array<{ type?: string; chat_id?: string; total_credits?: number }> }) =>
			(day.items || []).filter((item) => item.type === 'chat')
		);
		const createdChatIndex = chatItems.findIndex((item: { chat_id?: string }) => item.chat_id === createdChatId);
		expect(createdChatIndex, 'Expected the newly created chat in the reconciled Usage overview').toBeGreaterThanOrEqual(0);
		const expectedOverviewCredits = chatItems[createdChatIndex].total_credits;
		expect(expectedOverviewCredits).toBeGreaterThan(0);

		// Click the usage item for the chat created by this test.
		// These are SettingsItem components rendered as usage overview chat rows.
		const createdChatUsageEntry = settingsMenu.getByTestId('usage-overview-chat-row').nth(createdChatIndex);
		await expect(createdChatUsageEntry).toBeVisible({ timeout: 15000 });
		await expect(createdChatUsageEntry).toContainText(new RegExp(`${expectedOverviewCredits}\\s*credits`, 'i'));
		const overviewCredits = trailingCredits(await createdChatUsageEntry.textContent());
		await createdChatUsageEntry.click();
		logStep('Clicked first usage entry (drill into chat entries)');
		await takeScreenshot(page, 'chat-entries-list');

		// Wait for chat entries to load, then open the entry that exposes token details.
		// Usage history can include non-AI rows without token data, so try visible buttons
		// until the receipt-style token rows are present.
		await page.waitForTimeout(2000);
		const usageDetailView = page.getByTestId('usage-detail-view');
		const chatEntryButtons = usageDetailView.getByTestId('usage-chat-entry');
		await expect(chatEntryButtons.first()).toBeVisible({ timeout: 10000 });
		const buttonCount = await chatEntryButtons.count();
		expect(buttonCount, 'Expected multiple usage entries for the app-assisted chat').toBeGreaterThan(1);
		let detailCredits = 0;
		for (let index = 0; index < buttonCount; index += 1) {
			detailCredits += trailingCredits(await chatEntryButtons.nth(index).textContent());
		}
		expect(overviewCredits, 'Overview chat credits must equal the sum of its detail entries').toBe(detailCredits);
		let openedTokenEntry = false;
		for (let index = 0; index < buttonCount; index += 1) {
			const button = chatEntryButtons.nth(index);
			await button.click();
			await expect(usageDetailView).toBeVisible({ timeout: 10000 });
			if (await page.getByTestId('usage-input-tokens').isVisible({ timeout: 3000 }).catch(() => false)) {
				openedTokenEntry = true;
				break;
			}
			const backButton = usageDetailView.getByRole('button', { name: /back/i });
			await backButton.click();
			await page.waitForTimeout(500);
		}
		expect(openedTokenEntry, 'Expected at least one chat usage entry with token breakdown').toBe(true);
		logStep('Clicked chat entry with token breakdown to see detail view');
		logStep('Usage detail view is visible');
		await takeScreenshot(page, 'usage-detail-view');
		const desktopViewport = page.viewportSize();
		await page.setViewportSize({ width: 390, height: 844 });
		await expect(usageDetailView).toBeVisible();
		await takeScreenshot(page, 'usage-detail-view-mobile');
		if (desktopViewport) {
			await page.setViewportSize(desktopViewport);
		}

		// Step 4: Extract token values from the receipt-style breakdown
		// All rows use data-testid on the row and data-testid="entry-value" on the value span

		// Total input tokens (bold row with separator)
		const inputTokensRow = page.getByTestId('usage-input-tokens');
		await expect(inputTokensRow).toBeVisible({ timeout: 10000 });
		const inputTokensText = await inputTokensRow.getByTestId('entry-value').textContent();
		const inputTokens = parseInt((inputTokensText || '0').replace(/[.,\s]/g, ''), 10);
		logStep(`Total input tokens: ${inputTokens}`);

		// Output tokens (AI response)
		const outputTokensRow = page.getByTestId('usage-output-tokens');
		await expect(outputTokensRow).toBeVisible({ timeout: 5000 });
		const outputTokensText = await outputTokensRow.getByTestId('entry-value').textContent();
		const outputTokens = parseInt((outputTokensText || '0').replace(/[.,\s]/g, ''), 10);
		logStep(`Output tokens (AI response): ${outputTokens}`);

		// System prompt tokens
		const systemPromptRow = page.getByTestId('usage-system-prompt-tokens');
		await expect(systemPromptRow).toBeVisible({ timeout: 5000 });
		const systemPromptText = await systemPromptRow.getByTestId('entry-value').textContent();
		const systemPromptTokens = parseInt((systemPromptText || '0').replace(/[.,\s]/g, ''), 10);
		logStep(`System prompt tokens: ${systemPromptTokens}`);

		// User input tokens (your input)
		const userInputRow = page.getByTestId('usage-user-input-tokens');
		await expect(userInputRow).toBeVisible({ timeout: 5000 });
		const userInputText = await userInputRow.getByTestId('entry-value').textContent();
		const userInputTokens = parseInt((userInputText || '0').replace(/[.,\s]/g, ''), 10);
		logStep(`User input tokens: ${userInputTokens}`);

		// App skill tokens (optional — only shown when tool iterations > 0)
		const appSkillRow = page.getByTestId('usage-app-skill-tokens');
		let appSkillTokens = 0;
		const appSkillVisible = await appSkillRow.isVisible().catch(() => false);
		if (appSkillVisible) {
			const appSkillText = await appSkillRow.getByTestId('entry-value').textContent();
			appSkillTokens = parseInt((appSkillText || '0').replace(/[.,\s]/g, ''), 10);
			logStep(`App skill tokens: ${appSkillTokens}`);

			// When app skills row is visible, the hint should also be visible
			const appSkillsHint = page.getByTestId('usage-app-skills-hint');
			await expect(appSkillsHint).toBeVisible({ timeout: 3000 });
			logStep('App skills hint is visible');
		} else {
			logStep('No app skill tokens row (no tool iterations — expected for simple queries)');
		}

		await takeScreenshot(page, 'token-values-extracted');

		// Step 5: Validate receipt-style breakdown
		// All base values must be positive
		expect(inputTokens).toBeGreaterThan(0);
		expect(outputTokens).toBeGreaterThan(0);
		expect(systemPromptTokens).toBeGreaterThan(0);
		expect(userInputTokens).toBeGreaterThan(0);

		// Receipt validation: sub-items must sum to the total input.
		// system_prompt + user_input + app_skills = total_input
		// We allow up to 30% deviation because tiktoken estimates won't perfectly
		// match the provider's native tokenizer (different tokenization algorithms).
		// The app_skills row is computed as: total - system - user, so when it's
		// present the sum is exact. When absent (no tool iterations), we compare
		// system + user against total directly.
		const breakdownSum = systemPromptTokens + userInputTokens + appSkillTokens;
		const ratio = breakdownSum / inputTokens;
		logStep(
			`Receipt breakdown: system(${systemPromptTokens}) + user(${userInputTokens}) + app_skills(${appSkillTokens}) = ${breakdownSum} vs total_input(${inputTokens}), ratio=${ratio.toFixed(3)}`
		);

		if (appSkillTokens > 0) {
			// When app skills row is present, the sum must be exact (it's computed as the difference)
			expect(breakdownSum).toBe(inputTokens);
			logStep('App skills present — breakdown sums exactly to total (computed row)');
		} else {
			// Without app skills: system + user ≈ input (within 30% for tiktoken estimation drift)
			expect(ratio).toBeGreaterThan(0.7);
			expect(ratio).toBeLessThan(1.3);

			if (ratio < 0.9 || ratio > 1.1) {
				logStep(
					`WARNING: Token ratio ${ratio.toFixed(3)} is outside ideal 0.9-1.1 range. ` +
					`This may indicate remaining estimation drift.`
				);
			}
		}

		await takeScreenshot(page, 'token-validation-complete');

		// Step 6: Clean up — delete the test chat
		// Close settings first
		await page.evaluate(() => {
			window.location.hash = '';
		});
		await page.waitForTimeout(500);
		// Press Escape to close settings if still open
		await page.keyboard.press('Escape');
		await page.waitForTimeout(500);
		await deleteActiveChat(page, logStep, takeScreenshot);
		logStep('Test chat deleted');
	});
});
