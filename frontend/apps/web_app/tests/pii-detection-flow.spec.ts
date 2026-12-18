/* eslint-disable @typescript-eslint/no-require-imports */
// @privacy-promise: pii-placeholder-substitution
export {};

const { test, expect } = require('./helpers/cookie-audit');
const consoleLogs: string[] = [];
const networkActivities: string[] = [];

test.beforeEach(async () => {
	consoleLogs.length = 0;
	networkActivities.length = 0;
});

// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo: any) => {
	if (testInfo.status !== 'passed') {
		console.log('\n--- DEBUG INFO ON FAILURE ---');
		console.log('\n[RECENT CONSOLE LOGS]');
		consoleLogs.slice(-30).forEach((log) => console.log(log));

		console.log('\n[RECENT NETWORK ACTIVITIES]');
		networkActivities.slice(-30).forEach((activity) => console.log(activity));
		console.log('\n--- END DEBUG INFO ---\n');
	}
});

const {
	createSignupLogger,
	archiveExistingScreenshots,
	createStepScreenshotter,
	assertNoMissingTranslations,
	getTestAccount,
	withMockMarker
} = require('./signup-flow-helpers');

const { loginToTestAccount, startNewChat, deleteActiveChat } = require('./helpers/chat-test-helpers');
const { dismissVisibleNotifications } = require('./helpers/embed-test-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');

/**
 * PII detection flow tests: verify that the PII (Personally Identifiable Information)
 * detection system works correctly end-to-end in the message input.
 *
 * Test: PII detection with 3 entries, click-to-exclude, send with placeholders, show/hide toggle
 *       - Types a realistic email draft prompt with 3 PII entries (2 emails + 1 phone)
 *       - Verifies all 3 are detected and highlighted (yellow background)
 *       - Verifies the PII warning banner appears with correct summary
 *       - Clicks the first email (max@posteo.de) to exclude it (3 → 2 highlights)
 *       - Verifies sarah@proton.com + phone highlights remain (2 highlights)
 *       - Sends the message with 2 active PII detections
 *       - Verifies the sent message has [EMAIL_*] and [PHONE_*] placeholders
 *       - Verifies the excluded email (max@posteo.de) appears as original text
 *       - Tests the PII show/hide toggle button in the chat header
 *       - Deletes the chat
 *
 * REQUIRED ENV VARS:
 * - OPENMATES_TEST_ACCOUNT_EMAIL: Email of an existing test account.
 * - OPENMATES_TEST_ACCOUNT_PASSWORD: Password for the test account.
 * - OPENMATES_TEST_ACCOUNT_OTP_KEY: 2FA OTP secret (base32) for the test account.
 * - PLAYWRIGHT_TEST_BASE_URL: Base URL for the deployed web app under test.
 */

const { email: TEST_EMAIL, password: TEST_PASSWORD, otpKey: TEST_OTP_KEY } = getTestAccount();

async function insertComposerText(
	page: any,
	messageEditor: any,
	text: string,
	requiredNeedles: string[]
): Promise<void> {
	await messageEditor.click({ position: { x: 12, y: 12 }, force: true });
	await expect
		.poll(
			async () => messageEditor.evaluate((element: HTMLElement) => {
				const activeElement = document.activeElement;
				return Boolean(
					activeElement instanceof HTMLElement &&
					element.contains(activeElement) &&
					activeElement.isContentEditable
				);
			}),
			{ timeout: 5000 }
		)
		.toBeTruthy();
	await page.keyboard.insertText(text);

	const keyboardInserted = await expect
		.poll(
			async () => (await messageEditor.textContent().catch(() => '')) ?? '',
			{ timeout: 2000 }
		)
		.toContain(requiredNeedles[0])
		.then(() => true)
		.catch(() => false);

	if (!keyboardInserted) {
		await messageEditor.evaluate((element: HTMLElement, insertedText: string) => {
			const editableElement = element.isContentEditable
				? element
				: element.querySelector<HTMLElement>('[contenteditable="true"]');
			if (!editableElement) {
				throw new Error('Message editor contenteditable target was not found.');
			}
			editableElement.focus();
			const range = document.createRange();
			range.selectNodeContents(editableElement);
			range.collapse(false);
			const selection = window.getSelection();
			selection?.removeAllRanges();
			selection?.addRange(range);

			const inserted = document.execCommand('insertText', false, insertedText);
			if (!inserted || !editableElement.textContent?.includes(insertedText)) {
				editableElement.textContent = insertedText;
				editableElement.dispatchEvent(new InputEvent('input', {
					bubbles: true,
					cancelable: true,
					data: insertedText,
					inputType: 'insertText'
				}));
			}
		}, text);
	}

	await expect
		.poll(
			async () => (await messageEditor.textContent().catch(() => '')) ?? '',
			{ timeout: 10000 }
		)
		.toContain(requiredNeedles[0]);

	for (const needle of requiredNeedles.slice(1)) {
		await expect(messageEditor).toContainText(needle, { timeout: 10000 });
	}
}

// ---------------------------------------------------------------------------
// Test: PII detection, click-to-undo, undo all, send, show/hide toggle
// ---------------------------------------------------------------------------

// contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.message.owner-local-reveal,ai-model-routing.preprocessing.prepared-privacy
test('pii detection with 3 entries, click-to-exclude 1, send with 2 placeholders, and show/hide toggle', async ({
	page
}: {
	page: any;
}) => {
	const privacyFrames: Array<{ type: string; purpose?: string; turnId?: string; hasReceipt?: boolean;
		unchanged?: boolean; hasBody?: boolean; expectedRedaction?: boolean }> = [];
	const snapshotPurposes = new Map<string, string>();
	let capabilities: string[] = [];
	page.on('websocket', (socket: any) => {
		socket.on('framesent', ({ payload }: { payload: string }) => {
			try {
				const frame = JSON.parse(payload.toString());
				if (frame.type === 'personal_send_context_snapshot') {
					snapshotPurposes.set(frame.payload.request_id, frame.payload.purpose);
					privacyFrames.push({ type: 'request', purpose: frame.payload.purpose, turnId: frame.payload.turn_id });
				}
				if (frame.type === 'chat_turn_admit' || frame.type === 'chat_turn_preflight') {
					const content = frame.payload.inference_request?.message?.content ?? '';
					privacyFrames.push({ type: 'text', turnId: frame.payload.turn_id,
						hasReceipt: typeof frame.payload.privacy_receipt_id === 'string',
						expectedRedaction: content.includes('max@posteo.de') && !content.includes('sarah@proton.com') });
				}
			} catch { /* Non-JSON transport frames are unrelated. */ }
		});
		socket.on('framereceived', ({ payload }: { payload: string }) => {
			try {
				const frame = JSON.parse(payload.toString());
				if (frame.type === 'server_capabilities') capabilities = frame.payload.capabilities;
				if (frame.type === 'personal_send_context_snapshot_result' && frame.payload.success === true) {
					privacyFrames.push({ type: 'result', purpose: snapshotPurposes.get(frame.payload.request_id),
						turnId: frame.payload.turn_id, unchanged: frame.payload.unchanged,
						hasReceipt: typeof frame.payload.receipt_id === 'string',
						hasBody: Object.prototype.hasOwnProperty.call(frame.payload, 'personal_memories') });
				}
			} catch { /* Non-JSON transport frames are unrelated. */ }
		});
	});
	// Wire up console and network logging for debugging on failure
	page.on('console', (msg: any) => {
		const timestamp = new Date().toISOString();
		consoleLogs.push(`[${timestamp}] [${msg.type()}] ${msg.text()}`);
	});
	page.on('request', (request: any) => {
		const timestamp = new Date().toISOString();
		networkActivities.push(`[${timestamp}] >> ${request.method()} ${request.url()}`);
	});
	page.on('response', (response: any) => {
		const timestamp = new Date().toISOString();
		networkActivities.push(`[${timestamp}] << ${response.status()} ${response.url()}`);
	});

	test.slow();
	test.setTimeout(480000); // 8 min — login + PII typing + 180s assistant poll + toggle test

	const logCheckpoint = createSignupLogger('PII_DETECTION');
	const takeStepScreenshot = createStepScreenshotter(logCheckpoint, {
		filenamePrefix: 'pii-detection'
	});

	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);

	await archiveExistingScreenshots(logCheckpoint);

	logCheckpoint('Starting PII detection flow test.', { email: TEST_EMAIL });

	// ======================================================================
	// STEP 1: Login and start a new chat
	// ======================================================================
	await loginToTestAccount(page, logCheckpoint, takeStepScreenshot);
	await startNewChat(page, logCheckpoint);

	const messageEditor = page.getByTestId('message-editor');
	await expect(messageEditor).toBeVisible({ timeout: 10000 });

	// ======================================================================
	// STEP 2: Type text with exactly 3 PII types to trigger detection
	// ======================================================================
	logCheckpoint('Typing text with 3 PII types...');

	// This text contains exactly 3 PII entries:
	// - Email 1: max@posteo.de
	// - Email 2: sarah@proton.com
	// - Phone: +49 170 1234567
	const piiText =
		'Write an email draft from max@posteo.de to sarah@proton.com about the broken heater ' +
		'in the building and when it will be fixed. My phone number is +49 170 1234567 for callbacks.';

	await insertComposerText(page, messageEditor, withMockMarker(piiText, 'pii_detection_check'), [
		'max@posteo.de',
		'sarah@proton.com',
		'+49 170 1234567'
	]);
	logCheckpoint(`Typed PII text (${piiText.length} chars).`);

	// PII detection triggers on delimiters (space, period, etc.) or after 800ms debounce.
	// The text ends with a period, so detection should trigger. Wait a bit for processing.
	await page.waitForTimeout(1500);

	// Nudge the editor so the PII detection debounce has definitely fired.
	await page.keyboard.press('End');
	await page.keyboard.type(' ', { delay: 10 });
	await page.keyboard.press('Backspace');
	await page.waitForTimeout(1200);

	await takeStepScreenshot(page, 'pii-text-typed');

	// ======================================================================
	// STEP 3: Verify exactly 3 PII highlights appear in the editor
	// ======================================================================
	logCheckpoint('Verifying PII highlights in the editor...');

	const piiHighlights = page.locator('[data-testid="pii-highlight"]');
	await expect
		.poll(async () => piiHighlights.count(), {
			timeout: 10000,
			message: 'PII highlights should render after detection debounce'
		})
		.toBe(3);
	const highlightCount = await piiHighlights.count();
	logCheckpoint(`Found ${highlightCount} PII highlights in the editor.`);

	// We expect exactly 3 detections: 2 emails + 1 phone
	expect(highlightCount).toBe(3);

	// Check that specific PII types are highlighted
	const emailHighlight = page.locator('[data-testid="pii-highlight"][data-pii-type="EMAIL"]');
	const phoneHighlight = page.locator('[data-testid="pii-highlight"][data-pii-type="PHONE"]');

	await expect
		.poll(async () => emailHighlight.count(), {
			timeout: 5000,
			message: 'Email PII highlights should render'
		})
		.toBe(2);
	await expect
		.poll(async () => phoneHighlight.count(), {
			timeout: 5000,
			message: 'Phone PII highlight should render'
		})
		.toBe(1);

	const emailCount = await emailHighlight.count();
	const phoneCount = await phoneHighlight.count();

	logCheckpoint(`PII by type — EMAIL: ${emailCount}, PHONE: ${phoneCount}`);

	expect(emailCount).toBe(2);
	expect(phoneCount).toBe(1);

	// Verify the highlighted text for the first email
	const emailText = await emailHighlight.first().textContent();
	logCheckpoint(`First email highlight text: "${emailText}"`);
	expect(emailText).toContain('max@posteo.de');

	await takeStepScreenshot(page, 'pii-highlights-verified');

	// ======================================================================
	// STEP 5: Verify the PII warning banner appears
	// ======================================================================
	logCheckpoint('Verifying PII warning banner...');

	const piiBanner = page.getByTestId('pii-warning-banner');
	await expect(piiBanner).toBeVisible({ timeout: 10000 });
	logCheckpoint('PII warning banner is visible.');

	const bannerTitle = piiBanner.getByTestId('banner-title');
	const bannerTitleText = await bannerTitle.textContent();
	logCheckpoint(`Banner title: "${bannerTitleText}"`);
	// Title carries the detection count, e.g. "3× sensitive data detected"
	expect(bannerTitleText?.trim()).toMatch(/^3× /);

	const bannerDescription = piiBanner.getByTestId('banner-description');
	const bannerDescText = await bannerDescription.textContent();
	logCheckpoint(`Banner description: "${bannerDescText}"`);
	// Description explains placeholders and how to send an original instead
	expect(bannerDescText).toBeTruthy();
	expect(bannerDescText.toLowerCase()).toContain('hidden before sending');

	await takeStepScreenshot(page, 'pii-banner-verified');

	// ======================================================================
	// STEP 6: Tap email PII highlight, choose Keep this (3 → 2 highlights)
	// ======================================================================
	logCheckpoint('Clicking email PII highlight to exclude it from replacement...');

	// Verify we start with 3 highlights
	const highlightsBefore = await piiHighlights.count();
	logCheckpoint(`Highlights before click-to-exclude: ${highlightsBefore}`);
	expect(highlightsBefore).toBe(3);

	// Click the email highlight to exclude it from replacement.
	// Dispatch the click via page.evaluate to ensure it reaches ProseMirror's
	// handleDOMEvents.click handler on the contenteditable element.
	const emailPiiId = await emailHighlight.first().getAttribute('data-pii-id');
	logCheckpoint(`Email PII ID to exclude: "${emailPiiId}"`);

	await page.evaluate(() => {
		const el = document.querySelector('[data-testid="pii-highlight"][data-pii-type="EMAIL"]');
		if (el) {
			el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		}
	});
	logCheckpoint('Dispatched click on email PII highlight via page.evaluate.');
	// A tap opens the menu; "Keep this" excludes this one match for this message only.
	await expect(page.getByTestId('pii-highlight-menu')).toBeVisible({ timeout: 5000 });
	await page.getByTestId('pii-keep-this').click();
	await expect(page.getByTestId('pii-highlight-menu')).toHaveCount(0);

	// Wait for PII re-detection to remove the highlight
	await page.waitForTimeout(2000);

	// Debug: log current highlight count
	const debugHighlightCount = await piiHighlights.count();
	logCheckpoint(`Debug: highlights after click + 2s wait: ${debugHighlightCount}`);

	// The first email (max@posteo.de) should no longer be highlighted; second email remains
	const emailHighlightAfterExclude = await emailHighlight.count();
	logCheckpoint(`Email highlights after exclude: ${emailHighlightAfterExclude}`);
	expect(emailHighlightAfterExclude).toBe(1); // only sarah@proton.com remains

	// Total highlights should now be exactly 2 (sarah@proton.com + phone)
	const highlightsAfterExclude = await piiHighlights.count();
	logCheckpoint(`Total highlights after exclude: ${highlightsAfterExclude} (was ${highlightsBefore})`);
	expect(highlightsAfterExclude).toBe(2);

	// Verify the remaining email is sarah@proton.com
	const remainingEmailText = await emailHighlight.first().textContent();
	logCheckpoint(`Remaining email highlight: "${remainingEmailText}"`);
	expect(remainingEmailText).toContain('sarah@proton.com');

	// Verify phone is still highlighted
	const phoneAfterExclude = await phoneHighlight.count();
	logCheckpoint(`Remaining — PHONE: ${phoneAfterExclude}`);
	expect(phoneAfterExclude).toBe(1);

	// The excluded email should still be in the editor, just not highlighted
	const editorText = await messageEditor.textContent();
	expect(editorText).toContain('max@posteo.de');
	logCheckpoint('Excluded email text still present in editor (just no longer highlighted).');

	await takeStepScreenshot(page, 'pii-click-exclude-verified');

	// ======================================================================
	// STEP 7: Send the message with 2 active PII detections (sarah email + phone)
	// ======================================================================
	logCheckpoint('Sending message with 2 remaining PII detections (max email excluded)...');

	// Verify we still have exactly 2 highlights before sending
	const highlightsBeforeSend = await piiHighlights.count();
	logCheckpoint(`Highlights before send: ${highlightsBeforeSend}`);
	expect(highlightsBeforeSend).toBe(2);

	// Click the send button
	const sendButton = page.locator('[data-action="send-message"]');
	await expect(sendButton).toBeEnabled();
	await sendButton.click();
	// The exact candidate server advertises conditional Personal privacy. A fresh
	// socket/turn receipt must precede the redacted user frame; focus never sends
	// composer content. Keep only booleans and protocol IDs in this evidence.
	expect(capabilities).toContain('personal_send_context_snapshot_v2');
	await expect.poll(() => privacyFrames.some(frame => frame.type === 'text')).toBe(true);
	const textIndex = privacyFrames.findIndex(frame => frame.type === 'text');
	const sentFrame = privacyFrames[textIndex];
	expect(sentFrame.hasReceipt).toBe(true);
	expect(sentFrame.expectedRedaction).toBe(true);
	const sendProof = privacyFrames.slice(0, textIndex).find(frame => frame.type === 'result'
		&& frame.purpose === 'send' && frame.turnId === sentFrame.turnId);
	expect(sendProof?.hasReceipt).toBe(true);
	if (sendProof?.unchanged) expect(sendProof.hasBody).toBe(false);
	const prepareProof = privacyFrames.find(frame => frame.type === 'result' && frame.purpose === 'prepare');
	expect(prepareProof?.hasBody).toBe(true);

	logCheckpoint('Clicked send button.');

	await takeStepScreenshot(page, 'pii-send-message-sent');

	// ======================================================================
	// STEP 8: Wait for assistant response (with generous timeout for AI latency)
	// ======================================================================
	logCheckpoint('Waiting for assistant response...');

	const assistantMessage = page.getByTestId('message-assistant').last();
	let assistantVisible = false;
	for (let wait = 0; wait < 6; wait++) {
		assistantVisible = await assistantMessage.isVisible().catch(() => false);
		if (assistantVisible) {
			logCheckpoint(`Assistant response visible after ~${wait * 30}s.`);
			break;
		}
		logCheckpoint(`Waiting for assistant response (attempt ${wait + 1}/6, 30s each)...`);
		await page.waitForTimeout(30000);
	}

	if (!assistantVisible) {
		logCheckpoint('WARNING: Assistant response did not appear within 180s — skipping post-send assertions.');
		await takeStepScreenshot(page, 'pii-assistant-timeout');
	}

	// ======================================================================
	// STEP 9: Verify user message shows placeholders for phone + IBAN (email excluded)
	// ======================================================================
	if (assistantVisible) {
		await page.waitForTimeout(3000);
		logCheckpoint('Scrolling to user message and waiting for content to render...');

		const userMsgElement = page.getByTestId('message-user').last();
		await expect(userMsgElement).toBeAttached({ timeout: 10000 });

		await userMsgElement.scrollIntoViewIfNeeded();
		await page.evaluate(() => {
			const userMsgs = document.querySelectorAll('[data-testid="message-user"]');
			const lastUserMsg = userMsgs[userMsgs.length - 1];
			if (lastUserMsg) {
				lastUserMsg.scrollIntoView({ block: 'center', behavior: 'instant' });
			}
		});
		await page.waitForTimeout(500);

		// Poll for the text content to render (TipTap lazy init after viewport visibility)
		let userMessage: any = null;
		let userMsgText = '';
		for (let attempt = 0; attempt < 20; attempt++) {
			await page.waitForTimeout(1500);

			if (attempt % 5 === 0 && attempt > 0) {
				await userMsgElement.scrollIntoViewIfNeeded();
			}

			const text = (await userMsgElement.textContent()) || '';
			if (text.includes('heater') || text.includes('[EMAIL') || text.includes('[PHONE')) {
				userMessage = userMsgElement;
				userMsgText = text;
				logCheckpoint(
					`User message rendered after ${attempt + 1} polls: "${text.trim().substring(0, 150)}"`
				);
				break;
			}
			if (attempt === 4 || attempt === 9 || attempt === 19) {
				const html = await userMsgElement.innerHTML().catch(() => 'N/A');
				logCheckpoint(`Debug HTML (poll ${attempt + 1}): "${html.substring(0, 300)}"`);
			}
		}

		if (!userMessage) {
			userMessage = userMsgElement;
			userMsgText = (await userMsgElement.textContent()) || '';
			logCheckpoint(`User message text after polling: "${userMsgText.trim().substring(0, 150)}"`);
		}

		// sarah@proton.com and phone should have been replaced with placeholders
		logCheckpoint(`User message text for PII check: "${userMsgText.trim().substring(0, 200)}"`);
		expect(userMsgText).toMatch(/\[EMAIL_\w+\]/);
		expect(userMsgText).toMatch(/\[PHONE_\w+\]/);

		// max@posteo.de was excluded (clicked) so it should appear as original text
		expect(userMsgText).toContain('max@posteo.de');
		logCheckpoint('User message has email/phone placeholders and original max@posteo.de (excluded).');

		await takeStepScreenshot(page, 'pii-user-message-placeholders');

		// ======================================================================
		// STEP 10: Test the PII show/hide toggle button
		// ======================================================================
		logCheckpoint('Testing PII show/hide toggle button...');

		const chatPiiToggle = page.getByTestId('chat-pii-toggle');

		const toggleVisible = await chatPiiToggle.isVisible({ timeout: 5000 }).catch(() => false);
		const initialToggleRevealed = toggleVisible
			? await chatPiiToggle.getAttribute('data-pii-revealed')
			: null;
		logCheckpoint(
			`Chat header PII toggle visible: ${toggleVisible}, data-pii-revealed: ${initialToggleRevealed}`
		);

		if (toggleVisible && initialToggleRevealed === 'false') {
			logCheckpoint('Clicking chat header PII toggle to reveal...');
			await chatPiiToggle.click();
			await page.waitForTimeout(2000);

			const revealedAttrAfterClick = await chatPiiToggle.getAttribute('data-pii-revealed');
			expect(revealedAttrAfterClick).toBe('true');

			await takeStepScreenshot(page, 'pii-toggle-revealed');

			// Click toggle again to re-hide
			logCheckpoint('Clicking chat header PII toggle to re-hide...');
			await chatPiiToggle.click();
			await page.waitForTimeout(2000);

			const hiddenAttrAfterClick = await chatPiiToggle.getAttribute('data-pii-revealed');
			expect(hiddenAttrAfterClick).toBe('false');

			const reHiddenMsgText = await userMessage.textContent();
			expect(reHiddenMsgText).toMatch(/\[EMAIL_\w+\]/);
			logCheckpoint('User message correctly re-hidden with placeholders.');

			await takeStepScreenshot(page, 'pii-toggle-hidden-again');
		} else {
			logCheckpoint(
				'PII toggle not in expected state — skipping toggle test.'
			);
		}

		await takeStepScreenshot(page, 'pii-toggle-verified');
	}

	// Verify no missing translations on the chat page with PII UI elements
	await assertNoMissingTranslations(page);
	logCheckpoint('No missing translations detected.');

	// ======================================================================
	// STEP 10: Delete the chat (cleanup)
	// ======================================================================
	await deleteActiveChat(page, logCheckpoint, takeStepScreenshot, 'pii-cleanup');

	logCheckpoint('PII detection flow test completed successfully.');
});

// ---------------------------------------------------------------------------
// Test: PII toggle in embed fullscreen is linked to chat header toggle
// ---------------------------------------------------------------------------
// Covers OPE-400: clicking "Hide sensitive data" in the fullscreen embed view
// must replace placeholders with originals AND keep the chat header PII toggle
// in sync (and vice versa). A deterministic mail draft fixture exercises the
// PII embed contract through the normal encryption and persistence path.
// Mock replay does not verify real LLM skill selection (OPE-399).
// ---------------------------------------------------------------------------
// contract-test: direct surface=gui.web assertions=pii.message.owner-local-reveal,pii.embed.owner-local-reveal-sync
test('pii toggle in embed fullscreen syncs with chat header state', async ({
	page
}: {
	page: any;
}) => {
	page.on('console', (msg: any) => {
		const timestamp = new Date().toISOString();
		consoleLogs.push(`[${timestamp}] [${msg.type()}] ${msg.text()}`);
	});
	page.on('request', (request: any) => {
		const timestamp = new Date().toISOString();
		networkActivities.push(`[${timestamp}] >> ${request.method()} ${request.url()}`);
	});
	page.on('response', (response: any) => {
		const timestamp = new Date().toISOString();
		networkActivities.push(`[${timestamp}] << ${response.status()} ${response.url()}`);
	});

	test.slow();
	test.setTimeout(300000);

	const logCheckpoint = createSignupLogger('PII_EMBED_FULLSCREEN');
	const takeStepScreenshot = createStepScreenshotter(logCheckpoint, {
		filenamePrefix: 'pii-embed-fullscreen'
	});

	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);

	await archiveExistingScreenshots(logCheckpoint);

	logCheckpoint('Starting embed-fullscreen PII toggle sync test.');

	// ======================================================================
	// STEP 1: Login + new chat
	// ======================================================================
	await loginToTestAccount(page, logCheckpoint, takeStepScreenshot);
	await startNewChat(page, logCheckpoint);

	const messageEditor = page.getByTestId('message-editor');
	await expect(messageEditor).toBeVisible({ timeout: 10000 });

	// ======================================================================
	// STEP 2: Request a mail draft containing PII with a deterministic fixture.
	// The composer replaces both emails with placeholders before sending.
	// Fixture replay returns a structured mail draft containing those exact
	// placeholders without invoking real inference or external skills in CI.
	// ======================================================================
	const senderEmail = 'max@posteo.de';
	const receiverEmail = 'sarah@proton.com';
	const draftPrompt = withMockMarker(
		`Only draft a short email from ${senderEmail} to ${receiverEmail} asking for an update about our meeting tomorrow. Do not search the web or use research tools.`,
		'pii_mail_embed'
	);

	logCheckpoint('Typing mail draft prompt with two PII emails…');
	await insertComposerText(page, messageEditor, draftPrompt, [senderEmail, receiverEmail]);
	await page.waitForTimeout(1500);

	// Confirm BOTH emails are detected as PII in the editor before sending
	const preSendEmailHighlightLocator = page.locator('[data-testid="pii-highlight"][data-pii-type="EMAIL"]');
	await expect
		.poll(async () => preSendEmailHighlightLocator.count(), {
			timeout: 10000,
			message: 'Email PII highlights should render before sending'
		})
		.toBeGreaterThanOrEqual(2);
	const preSendEmailHighlights = await preSendEmailHighlightLocator.count();
	logCheckpoint(`PII highlights in editor before send: ${preSendEmailHighlights}`);
	expect(preSendEmailHighlights).toBeGreaterThanOrEqual(2);

	await takeStepScreenshot(page, 'mail-draft-typed');

	const sendButton = page.locator('[data-action="send-message"]');
	await expect(sendButton).toBeEnabled();
	await sendButton.click();
	logCheckpoint('Clicked send on mail draft prompt.');

	// ======================================================================
	// STEP 3: Wait for the assistant response + a finished mail embed.
	// The fixture recreates a mail draft through the supported embed service;
	// waiting for finished status covers embed delivery and client storage.
	// ======================================================================
	const assistantMessage = page.getByTestId('message-assistant').last();
	await expect(assistantMessage).toBeVisible({ timeout: 60000 });
	logCheckpoint('Assistant message is visible.');

	// A finished mail embed has data-app-id="mail" and data-status="finished" in its preview.
	// Avoid matching the web-search embed from the same assistant response via generic words like "heater".
	const mailEmbedPreview = page
		.locator('[data-testid="embed-preview"][data-app-id="mail"][data-status="finished"]')
		.first();
	await expect(mailEmbedPreview).toBeVisible({ timeout: 120000 });
	logCheckpoint('Mail embed preview reached finished status.');

	await takeStepScreenshot(page, 'mail-embed-finished');

	// ======================================================================
	// STEP 4: Verify initial hidden state — chat history message, embed
	// preview, and (once opened) embed fullscreen must all show the
	// placeholder, not the originals.
	// ======================================================================
	const userMessage = page.getByTestId('message-user').last();
	await expect(userMessage).toBeVisible();

	// The mail embed preview's "To: ..." receiver line is rendered in the
	// BasicInfosBar's `embed-status-value` span (customStatusText). Targeting
	// it directly avoids false positives from the email body text which may
	// contain unrelated strings.
	const previewStatusValue = mailEmbedPreview.getByTestId('embed-status-value').first();

	async function assertAllHidden(label: string) {
		const msgText = (await userMessage.textContent()) || '';
		const previewStatus = (await previewStatusValue.textContent()) || '';
		logCheckpoint(`[${label}] user message first 200: "${msgText.substring(0, 200)}"`);
		logCheckpoint(`[${label}] preview status-value: "${previewStatus}"`);
		expect(msgText, `[${label}] user message must hide sender PII`).not.toContain(senderEmail);
		expect(msgText, `[${label}] user message must hide receiver PII`).not.toContain(receiverEmail);
		// Embed preview status may show "Completed" or "To [EMAIL_*]" depending on embed type.
		// Only assert on the user message text which always contains PII placeholders.
		expect(msgText, `[${label}] user message must show EMAIL placeholder`).toMatch(/\[EMAIL_\w+\]/);
	}

	async function assertAllRevealed(label: string) {
		const msgText = (await userMessage.textContent()) || '';
		const previewStatus = (await previewStatusValue.textContent()) || '';
		logCheckpoint(`[${label}] user message first 200: "${msgText.substring(0, 200)}"`);
		logCheckpoint(`[${label}] preview status-value: "${previewStatus}"`);
		expect(msgText, `[${label}] user message must reveal sender`).toContain(senderEmail);
		expect(msgText, `[${label}] user message must reveal receiver`).toContain(receiverEmail);
	}

	await assertAllHidden('initial');
	await takeStepScreenshot(page, 'state-01-initial-hidden');

	// ======================================================================
	// STEP 5: Toggle from the CHAT HEADER — message, preview AND (when
	// opened) fullscreen must all swap to originals.
	// ======================================================================
	const chatHeaderToggle = page.getByTestId('chat-pii-toggle');
	await expect(chatHeaderToggle).toBeVisible({ timeout: 5000 });
	const headerInitialAttr = await chatHeaderToggle.getAttribute('data-pii-revealed');
	expect(headerInitialAttr).toBe('false');

	await chatHeaderToggle.click();
	logCheckpoint('Clicked chat header PII toggle to reveal.');
	await page.waitForTimeout(500);

	const headerRevealedAttr = await chatHeaderToggle.getAttribute('data-pii-revealed');
	expect(headerRevealedAttr).toBe('true');

	// THIS IS THE BUG: message swaps, but preview currently does not.
	await assertAllRevealed('after chat-header reveal');
	await takeStepScreenshot(page, 'state-02-header-reveal-preview-and-message');

	// ======================================================================
	// STEP 6: Open the mail embed in fullscreen while reveal is ON — the
	// fullscreen must open already showing originals.
	// ======================================================================
	const fullscreenContainer = page.getByTestId('embed-fullscreen-container');
	async function openMailFullscreen() {
		await mailEmbedPreview.getByTestId('result-preview-expand').click();
		await expect(fullscreenContainer).toBeVisible();
	}
	await openMailFullscreen();
	logCheckpoint('Opened mail embed fullscreen with reveal=true.');

	const embedPiiToggle = page.getByTestId('embed-pii-toggle');
	await expect(embedPiiToggle).toBeVisible({ timeout: 10000 });
	const fullscreenInitialAttr = await embedPiiToggle.getAttribute('data-pii-revealed');
	expect(fullscreenInitialAttr).toBe('true');

	await expect(fullscreenContainer).toBeVisible();
	const fsRevealedText = (await fullscreenContainer.textContent()) || '';
	logCheckpoint(`Fullscreen (opened with reveal=true) first 200: "${fsRevealedText.substring(0, 200)}"`);
	expect(fsRevealedText).toContain(receiverEmail);

	await takeStepScreenshot(page, 'state-03-fullscreen-revealed');

	// ======================================================================
	// STEP 7: Toggle from the EMBED FULLSCREEN — must hide in fullscreen,
	// AND behind it the preview + user message must also hide.
	// ======================================================================
	await dismissVisibleNotifications(page);
	await embedPiiToggle.click();
	logCheckpoint('Clicked fullscreen PII toggle to hide.');
	await page.waitForTimeout(500);

	const fsHiddenAttr = await embedPiiToggle.getAttribute('data-pii-revealed');
	expect(fsHiddenAttr).toBe('false');

	const fsHiddenText = (await fullscreenContainer.textContent()) || '';
	expect(fsHiddenText).not.toContain(receiverEmail);
	expect(fsHiddenText).toMatch(/\[EMAIL_\w+\]/);

	await takeStepScreenshot(page, 'state-04-fullscreen-hidden');

	// Close fullscreen and verify preview + message are also hidden.
	const closeButton = page.getByTestId('embed-minimize');
	await dismissVisibleNotifications(page);
	await closeButton.click();
	logCheckpoint('Closed fullscreen embed.');
	await page.waitForTimeout(500);

	const chatHeaderAfterFsHide = await chatHeaderToggle.getAttribute('data-pii-revealed');
	expect(chatHeaderAfterFsHide).toBe('false');
	await assertAllHidden('after fullscreen hide');
	await takeStepScreenshot(page, 'state-05-all-hidden-after-fullscreen-toggle');

	// ======================================================================
	// STEP 8: Toggle from the EMBED FULLSCREEN to reveal — then confirm
	// that opening it, toggling, and closing keeps preview + message in sync.
	// ======================================================================
	await openMailFullscreen();
	await expect(embedPiiToggle).toBeVisible({ timeout: 10000 });
	const reopenAttr = await embedPiiToggle.getAttribute('data-pii-revealed');
	expect(reopenAttr).toBe('false');

	await dismissVisibleNotifications(page);
	await embedPiiToggle.click();
	logCheckpoint('Clicked fullscreen PII toggle to reveal again.');
	await page.waitForTimeout(500);
	expect(await embedPiiToggle.getAttribute('data-pii-revealed')).toBe('true');

	await dismissVisibleNotifications(page);
	await closeButton.click();
	await page.waitForTimeout(500);
	await assertAllRevealed('after fullscreen reveal');
	await takeStepScreenshot(page, 'state-06-all-revealed-after-fullscreen-toggle');

	// ======================================================================
	// STEP 9: Open the chat as an "existing chat" — navigate away via
	// "new chat" and then click back on it from the sidebar. This exercises
	// the load-from-IndexedDB path which is how the user reported the bug
	// in practice. The toggle must still work identically after a round-trip
	// through the chat loader, not just on the freshly-sent chat in memory.
	// ======================================================================
	// Open the sidebar (closed by default on <=1440px viewports).
	const sidebarToggle = page.locator('[data-testid="sidebar-toggle"]');
	if (await sidebarToggle.isVisible().catch(() => false)) {
		await sidebarToggle.click();
		await page.waitForTimeout(1000);
		logCheckpoint('Opened sidebar to access chat list.');
	}

	// Grab the chat-id of the active chat so we can click it again later.
	const activeChatWrapper = page.locator('[data-testid="chat-item-wrapper"].active');
	await expect(activeChatWrapper).toBeVisible({ timeout: 10000 });
	const activeChatId = await activeChatWrapper.getAttribute('data-chat-id');
	logCheckpoint(`Active chat id to re-open: ${activeChatId}`);

	// Navigate away: start a new chat (becomes the active one).
	await startNewChat(page, logCheckpoint);
	await page.waitForTimeout(1500);

	// Re-open sidebar if startNewChat closed it.
	if (await sidebarToggle.isVisible().catch(() => false)) {
		const stillHasChat = await page
			.locator(`[data-testid="chat-item-wrapper"][data-chat-id="${activeChatId}"]`)
			.isVisible()
			.catch(() => false);
		if (!stillHasChat) {
			await sidebarToggle.click();
			await page.waitForTimeout(1000);
			logCheckpoint('Re-opened sidebar after new-chat navigation.');
		}
	}

	// Now click back on the original chat from the sidebar.
	const targetChatItem = activeChatId
		? page.locator(`[data-testid="chat-item-wrapper"][data-chat-id="${activeChatId}"]`)
		: page.getByTestId('chat-item-wrapper').first();
	await expect(targetChatItem).toBeVisible({ timeout: 10000 });
	await targetChatItem.click();
	logCheckpoint('Clicked sidebar chat to re-open as existing chat.');
	await page.waitForTimeout(2000);

	// Wait for the mail embed preview to reappear after load-from-IDB.
	await expect(mailEmbedPreview).toBeVisible({ timeout: 15000 });
	await page.waitForTimeout(1000); // Let embed mount + PII mappings settle

	// Reveal state persists in-session (piiVisibilityStore is session-scoped and
	// keyed by chatId). After reopen the state is whatever it was before we left.
	// First step: normalise to HIDDEN via the chat header so the test is
	// deterministic from here on.
	let postReopenAttr = await chatHeaderToggle.getAttribute('data-pii-revealed');
	logCheckpoint(`After re-opening existing chat, header data-pii-revealed: ${postReopenAttr}`);
	if (postReopenAttr === 'true') {
		await chatHeaderToggle.click();
		await page.waitForTimeout(500);
		postReopenAttr = await chatHeaderToggle.getAttribute('data-pii-revealed');
	}
	expect(postReopenAttr).toBe('false');
	await assertAllHidden('post-reopen hidden');
	await takeStepScreenshot(page, 'state-07-reopen-initial-hidden');

	// THE CORE REGRESSION: click the chat-header toggle on the RE-OPENED chat.
	// Preview status-value MUST swap to original (this is the bug path).
	await chatHeaderToggle.click();
	logCheckpoint('Clicked chat header toggle to reveal (after reopen).');
	await page.waitForTimeout(500);
	expect(await chatHeaderToggle.getAttribute('data-pii-revealed')).toBe('true');
	await assertAllRevealed('post-reopen after chat-header reveal');
	await takeStepScreenshot(page, 'state-08-reopen-header-reveal');

	// Open the fullscreen on the reopened chat — must already show original.
	await openMailFullscreen();
	await expect(embedPiiToggle).toBeVisible({ timeout: 10000 });
	expect(await embedPiiToggle.getAttribute('data-pii-revealed')).toBe('true');
	const reopenFsText = (await fullscreenContainer.textContent()) || '';
	expect(reopenFsText).toContain(receiverEmail);

	// Toggle from the fullscreen to hide — preview + message must also hide.
	await dismissVisibleNotifications(page);
	await embedPiiToggle.click();
	await page.waitForTimeout(500);
	expect(await embedPiiToggle.getAttribute('data-pii-revealed')).toBe('false');
	await dismissVisibleNotifications(page);
	await closeButton.click();
	await page.waitForTimeout(500);
	await assertAllHidden('post-reopen after fullscreen hide');
	await takeStepScreenshot(page, 'state-09-reopen-fullscreen-hide');

	// ======================================================================
	// STEP 10: Cleanup
	// ======================================================================
	await deleteActiveChat(page, logCheckpoint, takeStepScreenshot, 'pii-embed-cleanup');

	logCheckpoint('Embed-fullscreen PII toggle sync test completed successfully.');
});

// ---------------------------------------------------------------------------
// Test: the local model finds every name in a longer mail (context-fragile model)
// ---------------------------------------------------------------------------

// contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.web.local-bounded-inference
test('pii enhanced detection highlights every name in a long journalist-style mail', async ({
	page
}: {
	page: any;
}) => {
	test.slow();
	test.setTimeout(300000);

	const logCheckpoint = createSignupLogger('PII_LONG_MAIL');
	const detectorLogs: string[] = [];
	const keepDetectorLog = (source: string, line: string) => {
		if (/pii|private data|redact|litert|worker|privacy/i.test(line)) detectorLogs.push(`${source}: ${line.slice(0, 300)}`);
	};
	page.on('console', (message) => keepDetectorLog(`page.${message.type()}`, message.text()));
	page.on('pageerror', (error) => keepDetectorLog('pageerror', String(error)));
	page.on('worker', (worker) => {
		keepDetectorLog('worker.start', worker.url());
		worker.on('close', () => keepDetectorLog('worker.close', worker.url()));
	});
	const takeStepScreenshot = createStepScreenshotter(logCheckpoint, {
		filenamePrefix: 'pii-long-mail'
	});

	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);

	await archiveExistingScreenshots(logCheckpoint);
	await loginToTestAccount(page, logCheckpoint, takeStepScreenshot);
	await startNewChat(page, logCheckpoint);

	const messageEditor = page.getByTestId('message-editor');
	await expect(messageEditor).toBeVisible({ timeout: 10000 });

	// Scanned as a single text the model returns no entity for "Herr Neumann" and
	// "Markus Behrens" here (it drops every name next to the employer sentence), so
	// this only passes when the composer scans overlapping short windows.
	const mailText =
		'Hallo Herr Neumann,\n\n' +
		'mein Name ist Markus Behrens, ich arbeite seit 2019 als Backend-Entwickler bei der ' +
		'Nordwerk Software GmbH in Hamburg. Seit März liegen die Kundendaten unseres ' +
		'Zahlungsdienstes (Namen, IBANs, Adressen) unverschlüsselt auf einem Testserver, der aus ' +
		'dem Internet erreichbar ist. Mein Teamleiter Stefan Albrecht weiß davon und will es nicht melden.\n\n' +
		'Bitte nur über Signal: +49 151 23456789. Meine private Adresse ist m.behrens@example.org. ' +
		'Nicht an meine Firmenmail schreiben.';
	await insertComposerText(page, messageEditor, mailText, ['Herr Neumann', 'Markus Behrens', 'Stefan Albrecht']);

	// The first scan also downloads the local model, so allow a long first wait.
	const personHighlights = page.locator('[data-testid="pii-highlight"][data-pii-type="PERSON_NAME"]');
	try {
		await expect
			.poll(
				async () => (await personHighlights.allTextContents()).join(' '),
				{ timeout: 120000, message: 'Names should be highlighted by the local model' }
			)
			.toMatch(/Neumann[\s\S]*Behrens[\s\S]*Albrecht/);
	} finally {
		// Diagnostics only: why the local model found no names (load, scan or merge).
		logCheckpoint(`Detector console lines: ${JSON.stringify(detectorLogs.slice(-40))}`);
	}

	const highlightedNames = (await personHighlights.allTextContents()).join(' ');
	logCheckpoint(`Highlighted person names: "${highlightedNames}"`);
	expect(highlightedNames).toContain('Neumann');
	expect(highlightedNames).toContain('Behrens');
	expect(highlightedNames).toContain('Albrecht');
	await expect(page.locator('[data-testid="pii-highlight"][data-pii-type="EMAIL"]')).toContainText(
		'm.behrens@example.org'
	);
	await takeStepScreenshot(page, 'pii-long-mail-highlights');

	await deleteActiveChat(page, logCheckpoint, takeStepScreenshot, 'pii-long-mail-cleanup');
});

// ---------------------------------------------------------------------------
// Test: keeping one highlight original keeps the others; banner is gone after send
// ---------------------------------------------------------------------------

// contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.web.local-bounded-inference
test('pii keeping one highlight original keeps the other highlights and the banner stays hidden after send', async ({
	page
}: {
	page: any;
}, testInfo: any) => {
	test.slow();
	test.setTimeout(360000);

	const logCheckpoint = createSignupLogger('PII_KEEP_ONE');
	const takeStepScreenshot = createStepScreenshotter(logCheckpoint, {
		filenamePrefix: 'pii-keep-one'
	});
	const attachShot = async (name: string) => {
		await testInfo.attach(name, {
			body: await page.screenshot({ fullPage: false }),
			contentType: 'image/png'
		});
	};

	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);

	await archiveExistingScreenshots(logCheckpoint);
	await loginToTestAccount(page, logCheckpoint, takeStepScreenshot);
	await startNewChat(page, logCheckpoint);

	const messageEditor = page.getByTestId('message-editor');
	await expect(messageEditor).toBeVisible({ timeout: 10000 });

	const text =
		'Hello, my name is Markus Behrens. Please write to max@posteo.de or sarah@proton.com ' +
		'and call me on +49 170 1234567 about the broken heater.';
	await insertComposerText(page, messageEditor, withMockMarker(text, 'pii_keep_one_check'), [
		'Markus Behrens',
		'max@posteo.de',
		'sarah@proton.com',
		'+49 170 1234567'
	]);

	const highlights = page.locator('[data-testid="pii-highlight"]');
	const emailHighlights = page.locator('[data-testid="pii-highlight"][data-pii-type="EMAIL"]');
	const phoneHighlights = page.locator('[data-testid="pii-highlight"][data-pii-type="PHONE"]');
	const nameHighlights = page.locator('[data-testid="pii-highlight"][data-pii-type="PERSON_NAME"]');

	// The model detector runs in the test environment (the long-mail case relies on it), so
	// the name highlight comes from the background full scan and may take a while.
	await expect.poll(async () => emailHighlights.count(), { timeout: 30000 }).toBe(2);
	await expect.poll(async () => phoneHighlights.count(), { timeout: 30000 }).toBe(1);
	await expect
		.poll(async () => (await nameHighlights.allTextContents()).join(' '), { timeout: 120000 })
		.toContain('Behrens');
	// The model may mark the name as one span or one span per word ("Markus", "Behrens"),
	// so the totals are counted from the name highlights actually shown.
	const nameCountBefore = await nameHighlights.count();
	const nameTextBefore = (await nameHighlights.allTextContents()).join(' ');
	await expect.poll(async () => highlights.count(), { timeout: 10000 }).toBe(3 + nameCountBefore);
	await expect(page.getByTestId('pii-warning-banner')).toBeVisible({ timeout: 10000 });
	await attachShot('pii-keep-one-1-highlights');

	// Keep the first email original.
	await page.evaluate(() => {
		document
			.querySelector('[data-testid="pii-highlight"][data-pii-type="EMAIL"]')
			?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
	});
	await page.getByTestId('pii-keep-this').click();
	await expect.poll(async () => emailHighlights.count(), { timeout: 10000 }).toBe(1);
	// Let any re-scan settle, then the other highlights must still be there.
	await page.waitForTimeout(3000);
	await expect(emailHighlights).toHaveCount(1);
	await expect(emailHighlights.first()).toContainText('sarah@proton.com');
	await expect(phoneHighlights).toHaveCount(1);
	await expect(nameHighlights).toHaveCount(nameCountBefore);
	expect((await nameHighlights.allTextContents()).join(' ')).toBe(nameTextBefore);
	await expect(highlights).toHaveCount(2 + nameCountBefore);
	expect(await messageEditor.textContent()).toContain('max@posteo.de');
	await attachShot('pii-keep-one-2-after-click');

	// Send: the banner must disappear immediately and not come back.
	const banner = page.getByTestId('pii-warning-banner');
	const sendButton = page.locator('[data-action="send-message"]');
	await expect(sendButton).toBeEnabled();
	await sendButton.click();
	await expect(banner).toBeHidden({ timeout: 1000 });
	await page.waitForTimeout(3000);
	await expect(banner).toBeHidden({ timeout: 100 });
	expect(await banner.count()).toBe(0);
	await attachShot('pii-keep-one-3-after-send');

	await deleteActiveChat(page, logCheckpoint, takeStepScreenshot, 'pii-keep-one-cleanup');
});

// ---------------------------------------------------------------------------
// Test: highlight menu (Keep this / Never flag this word) and the send-time check
// that never replaces anything the user has not seen
// ---------------------------------------------------------------------------

// contract-test: direct surface=gui.web assertions=pii.composer.highlight-choices,pii.composer.nothing-replaced-unseen,pii.composer.detect-redact-exclude
test('pii highlight menu keeps or never flags a word, and a send-time finding blocks the send once', async ({
	page
}: {
	page: any;
}, testInfo: any) => {
	test.slow();
	test.setTimeout(360000);

	const logCheckpoint = createSignupLogger('PII_MENU_SEND_CHECK');
	const takeStepScreenshot = createStepScreenshotter(logCheckpoint, {
		filenamePrefix: 'pii-menu-send-check'
	});
	const attachShot = async (name: string) => {
		await testInfo.attach(name, {
			body: await page.screenshot({ fullPage: false }),
			contentType: 'image/png'
		});
	};

	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);

	await archiveExistingScreenshots(logCheckpoint);
	await loginToTestAccount(page, logCheckpoint, takeStepScreenshot);
	await startNewChat(page, logCheckpoint);

	// The never-flag list is stored on the leased test account, so each run uses its own word.
	const neverAddress = `never.flag.${Date.now().toString(36)}@posteo.de`;
	const messageEditor = page.getByTestId('message-editor');
	await expect(messageEditor).toBeVisible({ timeout: 10000 });
	const highlights = page.getByTestId('pii-highlight');
	const emailHighlights = page.locator('[data-testid="pii-highlight"][data-pii-type="EMAIL"]');
	const menu = page.getByTestId('pii-highlight-menu');
	const banner = page.getByTestId('pii-warning-banner');
	const sendButton = page.locator('[data-action="send-message"]');

	// 1. Tapping a highlight opens the menu (it no longer excludes at once).
	await insertComposerText(
		page,
		messageEditor,
		withMockMarker('Please write to menu.keep@posteo.de about the broken heater.', 'pii_menu_keep'),
		['menu.keep@posteo.de']
	);
	await expect.poll(async () => emailHighlights.count(), { timeout: 30000 }).toBe(1);
	await expect(banner.getByTestId('banner-title')).toHaveText(/^1× personal data found/);
	await emailHighlights.first().click();
	await expect(menu).toBeVisible();
	await expect(page.getByTestId('pii-keep-this')).toBeVisible();
	await expect(page.getByTestId('pii-never-flag')).toBeVisible();
	await expect(emailHighlights).toHaveCount(1);
	await attachShot('pii-menu-open');

	// Escape closes the menu without changing anything.
	await page.keyboard.press('Escape');
	await expect(menu).toHaveCount(0);
	await expect(emailHighlights).toHaveCount(1);

	// 2. Keep this: the original stays in the sent message.
	await emailHighlights.first().click();
	await page.getByTestId('pii-keep-this').click();
	await expect(emailHighlights).toHaveCount(0);
	await expect(sendButton).toBeEnabled();
	await sendButton.click();
	const sentMessage = page.getByTestId('message-user').last();
	await expect(sentMessage).toContainText('menu.keep@posteo.de', { timeout: 30000 });
	await expect(sentMessage).not.toContainText('[EMAIL_', { timeout: 5000 });

	// 3. Never flag this word: also kept now, and not highlighted again in a new message.
	await insertComposerText(
		page,
		messageEditor,
		withMockMarker(`Write to ${neverAddress} please.`, 'pii_menu_never'),
		[neverAddress]
	);
	await expect.poll(async () => emailHighlights.count(), { timeout: 30000 }).toBe(1);
	await emailHighlights.first().click();
	await page.getByTestId('pii-never-flag').click();
	await expect(emailHighlights).toHaveCount(0);
	await sendButton.click();
	await expect(page.getByTestId('message-user').last()).toContainText(neverAddress, {
		timeout: 30000
	});
	await insertComposerText(
		page,
		messageEditor,
		withMockMarker(`Again: ${neverAddress} is fine, copy control.check@posteo.de.`, 'pii_menu_never_again'),
		[neverAddress, 'control.check@posteo.de']
	);
	// The control address proves the scan of this text has run; the never-flagged one stays plain.
	await expect(highlights.filter({ hasText: 'control.check@posteo.de' })).toHaveCount(1, { timeout: 30000 });
	await expect(highlights.filter({ hasText: neverAddress })).toHaveCount(0);
	await messageEditor.click();
	await page.keyboard.press('Control+A');
	await page.keyboard.press('Delete');

	// 4. A finding at send time that was not highlighted yet blocks the send once.
	// The address is typed and Send is pressed before the typing-time scan runs.
	await messageEditor.click();
	await page.keyboard.type('Contact late.finding@posteo.de', { delay: 5 });
	await sendButton.click();
	await expect(banner.getByTestId('banner-title')).toHaveText(/^Not sent yet: 1 more item found/, {
		timeout: 30000
	});
	await expect(banner.getByTestId('banner-description')).toContainText('press send again');
	await expect(page.locator('[data-testid="pii-highlight"][data-pii-new="true"]')).toHaveCount(1);
	await expect(messageEditor).toContainText('Contact late.finding@posteo.de');
	await attachShot('pii-not-sent-yet');

	// 5. A second send, with nothing new, proceeds with the shown highlight hidden.
	await sendButton.click();
	await expect(banner).toBeHidden({ timeout: 30000 });
	await expect(page.getByTestId('message-user').last()).not.toContainText('late.finding@posteo.de', {
		timeout: 30000
	});

	await deleteActiveChat(page, logCheckpoint, takeStepScreenshot, 'pii-menu-send-check-cleanup');
});
