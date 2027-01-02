/* eslint-disable @typescript-eslint/no-require-imports */
// @privacy-promise: client-side-chat-encryption
/**
 * Chat flow test: login with existing account + 2FA, then send a message and validate
 * zero-knowledge encryption health through multiple lifecycle phases:
 *
 *   1. Initial login → send message → confirm AI response
 *   2. Console warn/error capture → save to file if any occurred
 *   3. `window.debug.chat` client-side data check (messages, title, category)
 *   4. Opened chat + message health check (title, category, icon, summary)
 *   4.5. Back to the timeline → the just-created chat is a card there with its title
 *   4.6. Ask again from the timeline → verify a second chat is created
 *   5. Tab reload → verify chat still decrypts correctly (no encryption errors)
 *   6. Logout → login again → verify chat still decrypts correctly
 *   7. Delete chat
 *
 * Runs on the timeline, the app's page at "/". Its cards take the place of the old chat list, and
 * window.debug.chat reads what is stored and decrypted on the device. A missing tool is a
 * failure, never a skipped check.
 *
 * Any console warn/error logs captured during phases 2–5 are saved to
 * playwright-artifacts/console-warnings-{chatId}.json for offline diagnosis.
 * The test itself only fails if chat data is missing or broken — not on mere warnings.
 *
 * REQUIRED ENV VARS:
 * - OPENMATES_TEST_ACCOUNT_EMAIL
 * - OPENMATES_TEST_ACCOUNT_PASSWORD
 * - OPENMATES_TEST_ACCOUNT_OTP_KEY
 * - PLAYWRIGHT_TEST_BASE_URL
 */
export {};

const { test, expect } = require('./helpers/cookie-audit');
const fs = require('fs');
const path = require('path');
const { skipWithoutCredentials } = require('./helpers/env-guard');

// ─── Log buckets ────────────────────────────────────────────────────────────
// All console messages captured for failure diagnostics.
const consoleLogs: string[] = [];
// Only warn / error entries — written to file if non-empty.
const warnErrorLogs: Array<{ timestamp: string; type: string; text: string }> = [];
const networkActivities: string[] = [];

test.beforeEach(async () => {
	consoleLogs.length = 0;
	warnErrorLogs.length = 0;
	networkActivities.length = 0;
});

test.afterEach(async ({ page }, testInfo: any) => {
	if (testInfo.status !== 'passed') {
		console.log('\n--- DEBUG INFO ON FAILURE ---');
		console.log('\n[RECENT CONSOLE LOGS]');
		consoleLogs.slice(-30).forEach((log) => console.log(log));
		// Chat-open diagnostics: the reason a chat shows "Try Again" is logged by
		// ActiveChat / the message-window fetch, long before the last 30 lines.
		console.log('\n[CHAT OPEN DIAGNOSTICS]');
		consoleLogs
			.filter((log) =>
				/\[(warning|error)\].*(ActiveChat|ChatSync|message window|workspace)/i.test(log) ||
				// The Rust history read failure is swallowed into a debug line.
				/\[(debug|info)\] \[ActiveChat\] (Database unavailable|No local messages|Loaded \d+ messages)/i.test(log)
			)
			.slice(-40)
			.forEach((log) => console.log(log));
		// Fixed-code Rust history stage marks (no content): which read path answered or failed.
		const rustHistoryState = await page
			.evaluate(() => ({
				history: document.documentElement.dataset.rustCoreHistory ?? null,
				source: document.documentElement.dataset.rustCoreHistorySource ?? null,
				marks: performance
					.getEntriesByType('mark')
					.map((entry) => entry.name)
					.filter((name) => name.startsWith('openmates:rust:'))
					.slice(-40)
			}))
			.catch(() => null);
		console.log('[RUST HISTORY STATE]', JSON.stringify(rustHistoryState));
		console.log('\n[RECENT NETWORK ACTIVITIES]');
		networkActivities.slice(-20).forEach((activity) => console.log(activity));
		console.log('\n--- END DEBUG INFO ---\n');
	}
});

const {
	createSignupLogger,
	archiveExistingScreenshots,
	createStepScreenshotter,
	assertNoMissingTranslations,
	getTestAccount,
	getE2EDebugUrl,
	installE2EServerContentOverrideGate,
	withMockMarker
} = require('./signup-flow-helpers');

const { injectOtelCapture, collectOtelSpans, saveOtelTimeline } = require('./helpers/otel-capture');
const { assertChatKeyInvariants } = require('./helpers/chat-key-invariants');
const { createVideoProofRuntime, defineVideoProof } = require('./helpers/video-proof');
const { expectTimelineShell, openTimelineSettings } = require('./helpers/timeline-settings');
const { expectSignedOutTimeline, openTimelineLogin } = require('./helpers/timeline-signup');
const { backToTimeline, cardOf, deleteOpenChat, openConversation, sendAsNewCard, writeQuestion } = require('./helpers/timeline-chat');

const { email: TEST_EMAIL, password: TEST_PASSWORD, otpKey: TEST_OTP_KEY } = getTestAccount();
const { submitPasswordAndHandleOtp, waitForChatReady } = require('./helpers/chat-test-helpers');

const CHAT_RESPONSE_MARKER = 'Open source conference recommendations test';
const CHAT_RESPONSE_SMOKE_TIMEOUT_MS = 90000;
const IS_PHONE_PROOF_CAPTURE = process.env.PLAYWRIGHT_VIDEO_WIDTH === '390'
	&& process.env.PLAYWRIGHT_VIDEO_HEIGHT === '844';

const CHAT_STREAMING_PHONE_PROOF = defineVideoProof({
	id: 'chat-streaming-phone-parity',
	title: 'Phone chat response streams with Apple-equivalent processing presentation',
	surface: 'web',
	devices: ['web-phone'],
	domain: 'app.dev.openmates.org',
	transcript: [
		{
			id: 'request',
			text: 'The phone chat shows the sent open source conference request above the composer.',
			checkpoint: 'request-visible',
			devices: ['web-phone']
		},
		{
			id: 'processing',
			text: 'The chat says that it is working, without covering the message.',
			checkpoint: 'processing-visible',
			devices: ['web-phone']
		},
		{
			id: 'first-chunk',
			text: 'The left-aligned assistant card shows the first answer chunk.',
			checkpoint: 'first-chunk-visible',
			devices: ['web-phone']
		},
		{
			id: 'complete',
			text: 'The same card grows into the completed response and the working line goes away.',
			checkpoint: 'response-complete',
			devices: ['web-phone']
		}
	],
	assertions: [
		{
			id: 'chat.request_visible',
			checkpoint: 'request-visible',
			visual: 'One sent user request is visible in the phone transcript.',
			devices: ['web-phone']
		},
		{
			id: 'chat.processing_line',
			checkpoint: 'processing-visible',
			visual: 'The working line stands below the messages and covers none of them.',
			devices: ['web-phone']
		},
		{
			id: 'chat.composer_shell',
			checkpoint: 'processing-visible',
			visual: 'The compact composer remains integrated with the chat surface without an opaque shell behind it.',
			devices: ['web-phone']
		},
		{
			id: 'chat.progressive_response',
			checkpoint: 'first-chunk-visible',
			visual: 'The assistant card at first-chunk-visible is visibly shorter than at response-complete.',
			devices: ['web-phone']
		},
		{
			id: 'chat.response_complete',
			checkpoint: 'response-complete',
			visual: 'The completed assistant card is left-aligned and appears once.',
			devices: ['web-phone']
		}
	],
	tutorial: { readingWordsPerSecond: 2.5, minimumHoldMs: 1800, maximumHoldMs: 5000 }
});

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Save warn/error logs to a JSON file in playwright-artifacts/.
 * Only writes the file if warnErrorLogs is non-empty.
 * Appends a new phase entry to an existing file if it already exists.
 */
function saveWarnErrorLogs(chatId: string, phase: string): void {
	if (warnErrorLogs.length === 0) return;

	const artifactsDir = path.resolve(process.cwd(), 'artifacts');
	fs.mkdirSync(artifactsDir, { recursive: true });

	const filePath = path.join(artifactsDir, `console-warnings-${chatId}.json`);

	// Load existing data (from a previous phase of the same test run) or start fresh.
	let existing: any = {
		chat_id: chatId,
		test: 'logs in and sends a chat message',
		run_timestamp: new Date().toISOString(),
		phases: {},
		total_warn_errors: 0
	};
	try {
		if (fs.existsSync(filePath)) {
			existing = JSON.parse(fs.readFileSync(filePath, 'utf8'));
		}
	} catch {
		// Ignore parse errors — start fresh
	}

	// Add this phase's entries and update total.
	existing.phases[phase] = warnErrorLogs.slice(); // snapshot of current buffer
	existing.total_warn_errors = Object.values(existing.phases as Record<string, any[]>).reduce(
		(sum: number, entries: any[]) => sum + entries.length,
		0
	);

	fs.writeFileSync(filePath, JSON.stringify(existing, null, 2), 'utf8');
	console.log(
		`[WARN/ERROR LOGS] Saved ${warnErrorLogs.length} entries for phase "${phase}" → ${filePath}`
	);

	// Clear the buffer so the next phase starts fresh.
	warnErrorLogs.length = 0;
}

/**
 * The report of the app's own debug tool for this chat. It starts a moment after the sign-in.
 * `silent` keeps the report, which names the key, out of the console and so out of the saved logs.
 */
async function inspectChatClientSide(page: any, chatId: string): Promise<string> {
	await page.waitForFunction(() => typeof (window as any).debug?.chat === 'function', undefined, { timeout: 30000 });
	const report = await page.evaluate((id: string) => (window as any).debug.chat(id, { silent: true, hideKeys: true }), chatId);
	expect(typeof report, 'the debug tool gives its report').toBe('string');
	return report;
}

/** Question and answer are stored on the device and decrypt with the chat's key. Gives the key's fingerprint back. */
async function assertStoredOnDevice(page: any, chatId: string, phase: string, logCheckpoint: (...args: any[]) => void): Promise<string> {
	const report = await inspectChatClientSide(page, chatId);
	expect(report).toContain(chatId);
	// One row per message: number, role, date, state, id.
	const rows = report.split('\n').filter((line) => /^\s+\d+\s+(user|assistant)\s/.test(line));
	logCheckpoint(`[${phase}] Messages in the report: ${rows.length}`);
	expect(rows.length).toBeGreaterThanOrEqual(2);
	expect(rows.filter((row) => row.includes('FAIL')), `[${phase}] every stored message decrypts`).toEqual([]);
	const fingerprint = extractKeyFingerprint(report);
	expect(fingerprint, `[${phase}] the chat has its key on the device`).toBeTruthy();
	return fingerprint as string;
}

/**
 * Extract the chat key fingerprint from a debug.chat report string.
 * The report line looks like: "Key: abcdef1234567890 (16 bytes, source: cache)"
 * or "Key: abcdef1234567890 [pass hideKeys:false to show full key]"
 * Returns the fingerprint (first 8-16 hex chars) or null if not found.
 */
function extractKeyFingerprint(inspectReport: string): string | null {
	const keyLine = inspectReport.split('\n').find(l => l.startsWith('Key:'));
	if (!keyLine) return null;
	// Extract the hex fingerprint after "Key: "
	const match = keyLine.match(/^Key:\s+([0-9a-f]{8,})/i);
	return match ? match[1] : null;
}

/**
 * Assert zero encryption-related errors in captured console logs.
 * Checks for CLIENT_DECRYPT failures, spurious key creation during sync,
 * and SYNC GUARD errors (which indicate missing keys during sync).
 *
 * IMPORTANT: Pass only the logs from the CURRENT phase (use logStartIndex to slice).
 * The full consoleLogs buffer accumulates across all phases, and Phase 1 legitimately
 * calls createKeyForNewChat for genuinely new chats.
 */
function assertNoEncryptionErrors(
	logs: string[],
	chatId: string,
	logCheckpoint: (...args: any[]) => void,
	phase: string
): void {
	// 1. No CLIENT_DECRYPT failures for the test chat. Reloading with the sidebar
	// open can surface historical decrypt errors from unrelated chats on shared
	// test accounts; the visible-message assertions below cover this chat's data.
	const decryptErrors = logs.filter(l => l.includes('CLIENT_DECRYPT') && l.includes('Failed'));
	if (decryptErrors.length > 0) {
		logCheckpoint(`[${phase}] ⚠️ Found ${decryptErrors.length} CLIENT_DECRYPT failure(s):`);
		decryptErrors.slice(0, 3).forEach(e => logCheckpoint(`  ${e.substring(0, 200)}`));
	}
	const decryptErrorsForTestChat = decryptErrors.filter(l => l.includes(chatId));
	expect(decryptErrorsForTestChat.length).toBe(0);

	// 2. No createKeyForNewChat for the test chat — this would mean the sync
	//    created a NEW random key, corrupting existing messages
	const spuriousKeyCreation = logs.filter(
		l => l.includes('Created new chat key for originator chat') && l.includes(chatId)
	);
	if (spuriousKeyCreation.length > 0) {
		logCheckpoint(
			`[${phase}] ❌ Sync created a NEW key for existing chat ${chatId} — ` +
			`this would corrupt all existing messages!`
		);
	}
	expect(spuriousKeyCreation.length).toBe(0);

	// 3. No SYNC GUARD errors — these indicate a chat was synced without a key
	const syncGuardErrors = logs.filter(l => l.includes('SYNC GUARD'));
	if (syncGuardErrors.length > 0) {
		logCheckpoint(
			`[${phase}] ⚠️ Found ${syncGuardErrors.length} SYNC GUARD error(s) — ` +
			`chats were synced without encryption keys`
		);
		syncGuardErrors.slice(0, 3).forEach(e => logCheckpoint(`  ${e.substring(0, 200)}`));
	}
	// SYNC GUARD for OTHER chats is a warning, not a failure — only fail if it's our test chat
	const syncGuardForTestChat = syncGuardErrors.filter(l => l.includes(chatId));
	expect(syncGuardForTestChat.length).toBe(0);

	logCheckpoint(`[${phase}] ✅ No encryption errors detected.`);
}

/** A bad answer can be reported from the answer itself. Nothing is sent here. */
async function assertAssistantFeedbackReportIssueFlow(
	page: any,
	logCheckpoint: (...args: any[]) => void,
	takeStepScreenshot: (...args: any[]) => Promise<void>
): Promise<void> {
	const badAnswer = page.getByTestId('tl-msg-bad');
	await expect(badAnswer).toBeVisible({ timeout: 30000 });
	await expect(badAnswer).toHaveAccessibleName('Bad answer');
	await takeStepScreenshot(page, '04b-bad-answer-ready');

	await badAnswer.click();
	const report = page.getByTestId('tl-report-sheet');
	await expect(report.getByTestId('report-issue-form')).toBeVisible({ timeout: 15000 });
	await expect(report.getByTestId('report-issue-title')).toHaveValue('Bad response quality', { timeout: 10000 });
	logCheckpoint('Bad answer opened report issue with prefilled title.');
	await takeStepScreenshot(page, '04c-bad-answer-report-prefilled');

	await page.getByTestId('tl-report-close').click();
	await expect(report).toHaveCount(0, { timeout: 10000 });
	await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-mode', 'chat');
}

/** A name the chat was given, not an empty or waiting one. */
async function assertRealTitle(title: any): Promise<string> {
	await expect(async () => {
		const text = ((await title.textContent()) || '').trim();
		expect(text).toBeTruthy();
		expect(text.toLowerCase()).not.toContain('untitled');
		expect(text.toLowerCase()).not.toContain('processing');
	}).toPass({ timeout: 45000 });
	return ((await title.textContent()) || '').trim();
}

/**
 * Assert that the opened chat shows real, decrypted content:
 * - Its title is not a placeholder and its icon is drawn
 * - Title, category, icon and summary are stored and could be decrypted with the chat's key
 * - Question and answer are readable, and no message or chat is shown as failed
 */
async function assertChatDecryptedCorrectly(
	page: any,
	logCheckpoint: (...args: any[]) => void,
	phase: string,
	chatId: string
): Promise<void> {
	logCheckpoint(`[${phase}] Asserting chat decryption health...`);
	const opened = page.getByTestId('tl-card-screen');
	await expect(opened).toHaveAttribute('data-card-id', chatId, { timeout: 10000 });

	const titleText = await assertRealTitle(page.getByTestId('tl-card-title'));
	logCheckpoint(`[${phase}] Chat title: "${titleText}"`);
	await expect(opened.locator('header .ic svg').first()).toBeVisible({ timeout: 10000 });

	// The page never shows the summary and draws a fallback for a missing category, so the stored fields are read.
	await expect(async () => {
		const report = await inspectChatClientSide(page, chatId);
		for (const field of ['Title', 'Category', 'Icon', 'Summary']) {
			expect(report, `${field} is stored and decrypted`).toMatch(new RegExp(`🟢 ${field}\\s+"[^"]`));
		}
		expect(report).not.toContain('DECRYPT FAILED');
	}).toPass({ timeout: 45000 });
	logCheckpoint(`[${phase}] Title, category, icon and summary are decrypted.`);

	await expect(page.getByTestId('tl-msg-user').first()).toBeVisible({ timeout: 10000 });
	const assistantMsg = page.getByTestId('tl-msg-assistant').last();
	await expect(assistantMsg).toBeVisible({ timeout: 10000 });
	await expect(assistantMsg).toContainText(CHAT_RESPONSE_MARKER, { timeout: 15000 });
	logCheckpoint(`[${phase}] Messages: user + assistant visible and contain expected content.`);

	await expect(page.getByTestId('tl-msg-refused'), 'no message is shown as not sent').toHaveCount(0);
	await expect(page.getByTestId('tl-chat-error'), 'the chat is not shown as failed').toHaveCount(0);
	logCheckpoint(`[${phase}] No messages in error state.`);
}

/**
 * Shared login sequence. Reused for both the initial login and the re-login after logout.
 */
async function performLogin(
	page: any,
	logCheckpoint: (...args: any[]) => void,
	takeStepScreenshot: (...args: any[]) => Promise<void>,
	screenshotPrefix: string,
	startRoute = '/'
): Promise<void> {
	await page.goto(getE2EDebugUrl(startRoute));
	await takeStepScreenshot(page, `${screenshotPrefix}-home`);

	// Once per journey start: this is the timeline, not another page.
	await expectTimelineShell(page);
	await openTimelineLogin(page);
	await takeStepScreenshot(page, `${screenshotPrefix}-login-dialog`);

	// Click Login tab to switch from signup to login view
	const loginTab = page.getByTestId('tab-login');
	await expect(loginTab).toBeVisible({ timeout: 10000 });
	await loginTab.click();

	const emailInput = page.locator('#login-email-input');
	await expect(emailInput).toBeVisible({ timeout: 15000 });
	await emailInput.fill(TEST_EMAIL);

	// Click the "Stay logged in" label (the visible toggle slider) so keys are persisted
	// to IndexedDB and survive page reloads. The underlying <input> is visually hidden by
	// the Toggle component's CSS, but the <label class="toggle"> wrapping it is clickable.
	const stayLoggedInLabel = page.locator(
		'label.toggle[for="stayLoggedIn"], label.toggle:has(#stayLoggedIn)'
	);
	try {
		await stayLoggedInLabel.waitFor({ state: 'visible', timeout: 3000 });
		const checkbox = page.locator('#stayLoggedIn');
		const isChecked = await checkbox.evaluate((el: HTMLInputElement) => el.checked);
		if (!isChecked) {
			await stayLoggedInLabel.click();
			logCheckpoint('Clicked "Stay logged in" toggle for persistence across reloads.');
		} else {
			logCheckpoint('"Stay logged in" toggle was already on.');
		}
	} catch {
		logCheckpoint('Could not find "Stay logged in" toggle — proceeding without it.');
	}

	await page.locator('#login-continue-button').click();
	logCheckpoint('Entered email and clicked continue.');

	const passwordInput = page.locator('#login-password-input');
	await expect(passwordInput).toBeVisible({ timeout: 15000 });
	await passwordInput.fill(TEST_PASSWORD);
	await takeStepScreenshot(page, `${screenshotPrefix}-password-entered`);

	await submitPasswordAndHandleOtp(page, TEST_OTP_KEY, logCheckpoint);

	// Attached, not visible: a link to a chat opens that chat over the timeline.
	await expect(page.locator('[data-phase="signedIn"][data-confirmed="true"]')).toBeAttached({ timeout: 60000 });
	await expect(page.getByTestId('tl-signed-out')).toHaveCount(0);
	logCheckpoint('Signed in on the timeline.');
	// Wait for phased sync to complete
	await page.waitForTimeout(5000);
}

// ─── Test ────────────────────────────────────────────────────────────────────

// contract-test: direct surface=gui.web assertions=chats.streaming.progressive-presentation,chats.rendering.assistant-document-convergence,chats.surface.semantic-parity,chats.open.server-read-after-failed-admission
test('logs in and sends a chat message', async ({ page }: { page: any }, testInfo: any) => {
	// ── Console log listeners ────────────────────────────────────────────────
	// Capture ALL console messages for failure diagnostics.
	// Separately track warn/error for the warn-log save feature.
	page.on('console', (msg: any) => {
		const timestamp = new Date().toISOString();
		const type = msg.type(); // 'log', 'info', 'warning', 'error', 'debug', etc.
		const text = msg.text();
		consoleLogs.push(`[${timestamp}] [${type}] ${text}`);
		if (type === 'warning' || type === 'error') {
			warnErrorLogs.push({ timestamp, type, text });
		}
	});

	// Network activity for failure diagnostics.
	page.on('request', (request: any) => {
		const timestamp = new Date().toISOString();
		networkActivities.push(`[${timestamp}] >> ${request.method()} ${request.url()}`);
	});
	page.on('response', (response: any) => {
		const timestamp = new Date().toISOString();
		networkActivities.push(`[${timestamp}] << ${response.status()} ${response.url()}`);
	});

	test.slow();
	// 7 minutes: covers send + message count check + header check + reload + logout + relogin + delete.
	// 300s was insufficient — Phase 7 (re-login) consistently timed out on GHA runners.
	test.setTimeout(420000);

	const logChatCheckpoint = createSignupLogger('CHAT_FLOW');
	const takeStepScreenshot = createStepScreenshotter(logChatCheckpoint);

	// Pre-test skip checks
	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);
	if (IS_PHONE_PROOF_CAPTURE) {
		await page.setViewportSize({ width: 390, height: 844 });
	}
	const proof = IS_PHONE_PROOF_CAPTURE
		? createVideoProofRuntime(CHAT_STREAMING_PHONE_PROOF, {
			device: 'web-phone',
			attach: testInfo.attach.bind(testInfo),
			captureFrame: () => page.screenshot({ type: 'png' })
		})
		: null;
	await archiveExistingScreenshots(logChatCheckpoint);
	logChatCheckpoint('Starting chat flow test.', { email: TEST_EMAIL });

	// =========================================================================
	// PHASE 1: Login + send message
	// =========================================================================
	await performLogin(page, logChatCheckpoint, takeStepScreenshot, '01');
	if (process.env.E2E_USE_MOCKS) {
		await installE2EServerContentOverrideGate(page, 'chat-flow-mock-marker');
	}

	// Inject OTel span capture — wraps fetch() to intercept OTLP exports
	// and store span data in window.__otelCapturedSpans for profiling.
	const otelInjected = await injectOtelCapture(page);
	logChatCheckpoint(`OTel capture injected: ${otelInjected}`);

	// =========================================================================
	// PHASE 1a: Verify database init + most recent chats load after login
	// =========================================================================
	// This catches the critical bug where a pending indexedDB.deleteDatabase()
	// blocks indexedDB.open(), causing init() to hang and sync to never complete.
	logChatCheckpoint('Phase 1a: Verifying database init and most recent chats...');

	// Wait for console logs indicating successful DB init + sync progress.
	// These are the critical markers: if init() hangs, we never see "Database opened"
	// and sync never gets past "1/4".
	const dbInitSuccess = await page.waitForEvent('console', {
		predicate: (msg: any) =>
			msg.text().includes('[ChatDatabase] Database opened successfully') ||
			msg.text().includes('[ChatDatabase] Loaded') ||
			msg.text().includes('[ChatSyncService] 2/4:'),
		timeout: 15000
	}).then(() => true).catch(() => false);

	if (!dbInitSuccess) {
		// Check for the specific stuck-deletion pattern
		const stuckDeletion = consoleLogs.some(
			(log) =>
				log.includes('Deletion in progress — waiting') ||
				log.includes('Database is being deleted')
		);
		if (stuckDeletion) {
			logChatCheckpoint(
				'CRITICAL: Database init stuck — pending deletion blocking open(). ' +
					'This is the isDeleting race condition bug.'
			);
		}
		logChatCheckpoint(
			'WARNING: Database init markers not detected within 15s. ' +
				'DB may be stuck or sync may have failed.'
		);
	} else {
		logChatCheckpoint('Database initialized and sync progressed past phase 1.');
	}

	// The syncing indicator of the page before had to go away; here the connection says that it is ready.
	await waitForChatReady(page, logChatCheckpoint, 60000);
	// A new account has the first screen, any other one its cards.
	const cards = page.locator('[data-testid="tl-card"][data-card-id]');
	const firstScreen = page.getByTestId('tl-first');
	await expect(cards.first().or(firstScreen).first()).toBeVisible({ timeout: 20000 });
	logChatCheckpoint(`Phase 1a passed: ${await cards.count()} cards on the timeline.`);
	await takeStepScreenshot(page, '01a-timeline-loaded');

	// Verify no "Database is being deleted" errors in console
	const deletionErrors = consoleLogs.filter(
		(log) =>
			log.includes('Database is being deleted') ||
			log.includes('Deletion in progress — waiting')
	);
	if (deletionErrors.length > 0) {
		logChatCheckpoint(
			`CRITICAL: Found ${deletionErrors.length} "Database is being deleted" error(s) in console`
		);
	}
	expect(deletionErrors.length).toBe(0);
	logChatCheckpoint('No database deletion errors detected in console.');

	// Send message. Every question typed on the timeline starts a new chat.
	const firstMessage = `First write the exact phrase "${CHAT_RESPONSE_MARKER}", then write exactly this sentence: A conference plan should balance talks, hallway time, and rest.`;
	const markedFirstMessage = withMockMarker(firstMessage, 'chat_recommendations');
	const sendButton = await writeQuestion(page, markedFirstMessage);
	await takeStepScreenshot(page, '02-message-filled');
	const messageSendStartedAt = Date.now();
	const chatId: string = await sendAsNewCard(page, sendButton);
	logChatCheckpoint(`Sent message: "${firstMessage}"`, { chatId });
	await openConversation(page, chatId);
	await takeStepScreenshot(page, '03-message-sent');
	const sentUserMessage = page.getByTestId('tl-msg-user').last();
	await expect(sentUserMessage).toBeVisible({ timeout: 15000 });
	await expect(sentUserMessage).toContainText(CHAT_RESPONSE_MARKER);
	await expect(sentUserMessage).not.toContainText('<<<TEST_MOCK');
	await expect(page.getByTestId('tl-msg-refused')).toHaveCount(0);
	if (proof) {
		await proof.assert('chat.request_visible', async () => {
			await expect(sentUserMessage).toBeVisible();
		});
		await proof.checkpoint('request-visible');
	}

	const working = page.getByTestId('tl-chat-working');
	const assistantResponse = page.getByTestId('tl-msg-assistant');
	let firstChunkText = '';
	if (proof) {
		await expect(working).toBeVisible({ timeout: 30000 });
		await proof.assert('chat.processing_line', async () => {
			await expect(working).toBeVisible();
		});
		await proof.assert('chat.composer_shell', async () => {
			await expect(page.getByTestId('tl-bottom')).toBeVisible();
		});
		await proof.checkpoint('processing-visible');

		// Capture before OTel collection can consume the fixture's observable chunk interval.
		const streamingAssistant = assistantResponse.last();
		await expect(streamingAssistant).toBeVisible({ timeout: 60000 });
		const streamingCard = assistantResponse.last();
		await expect(streamingCard).toContainText(CHAT_RESPONSE_MARKER, { timeout: 60000 });
		firstChunkText = ((await streamingCard.textContent()) || '').trim();
		await proof.assert('chat.progressive_response', async () => {
			expect(firstChunkText.length).toBeGreaterThan(0);
			await expect(working).toBeVisible();
		});
		await proof.checkpoint('first-chunk-visible');
	}

	// The address names the opened chat, so a reload comes back to it.
	await expect.poll(() => new URL(page.url()).searchParams.get('card'), { timeout: 15000 }).toBe(chatId);

	// Collect OTel spans — force-flushes the BatchSpanProcessor and reads
	// captured message.send.* spans. Done BEFORE AI response assertion so
	// timeline is saved even if that assertion fails (pre-existing flakiness).
	const otelSpans = await collectOtelSpans(page);
	const otelFilePath = saveOtelTimeline(otelSpans, chatId, 'message-send');
	logChatCheckpoint(`OTel timeline saved (${otelSpans.length} spans) to ${otelFilePath}`);

	// Wait for assistant response from the conference-planning fixture.
	logChatCheckpoint('Waiting for assistant response...');
	const permissionDialog = page.getByTestId('app-settings-memories-permission-dialog');
	const firstResponseOrPermission = await Promise.race([
		permissionDialog.waitFor({ state: 'visible', timeout: 60000 }).then(() => 'permission').catch(() => null),
		expect(assistantResponse.last()).toContainText(CHAT_RESPONSE_MARKER, { timeout: 60000 }).then(() => 'assistant').catch(() => null)
	]);
	if (firstResponseOrPermission === 'permission') {
		logChatCheckpoint('App memories permission dialog appeared; rejecting memories for deterministic test flow.');
		await page.getByTestId('btn-reject').click();
		await expect(permissionDialog).not.toBeVisible({ timeout: 10000 });
	}
	if (firstResponseOrPermission !== 'assistant') {
		await expect(assistantResponse.last()).toContainText(CHAT_RESPONSE_MARKER, { timeout: 60000 });
	}
	const messageResponseMs = Date.now() - messageSendStartedAt;
	console.log(`[PERF] chat_flow_message_response_ms=${messageResponseMs}`);
	logChatCheckpoint(`Message response latency: ${messageResponseMs}ms`, { messageResponseMs });
	expect(messageResponseMs, 'Chat response should arrive within the E2E smoke timeout').toBeLessThan(CHAT_RESPONSE_SMOKE_TIMEOUT_MS);
	await expect(working).toHaveCount(0, { timeout: 180000 });
	await expect(assistantResponse.last()).not.toHaveAttribute('data-streaming', 'true', { timeout: 30000 });
	logChatCheckpoint('Assistant response finished streaming.');
	if (proof) {
		await proof.assert('chat.response_complete', async () => {
			const completedCard = assistantResponse.last();
			const completedText = ((await completedCard.textContent()) || '').trim();
			const [cardBox, historyBox] = await Promise.all([
				page.getByTestId('tl-answer-bubble').last().boundingBox(),
				page.getByTestId('tl-chat-thread').boundingBox()
			]);
			expect(completedText.length).toBeGreaterThan(firstChunkText.length);
			expect(cardBox).not.toBeNull();
			expect(historyBox).not.toBeNull();
			expect(cardBox!.x).toBeLessThanOrEqual(historyBox!.x + 24);
			expect(cardBox!.x + cardBox!.width).toBeLessThanOrEqual(historyBox!.x + historyBox!.width);
			await expect(working).toHaveCount(0);
			await expect(assistantResponse).toHaveCount(1);
		});
		await proof.checkpoint('response-complete');
		await proof.attach();
		// Keep the completed chat unobscured through the proof renderer's caption tail.
		await page.waitForTimeout(5000);
	}
	await takeStepScreenshot(page, '04-response-received');
	logChatCheckpoint('Confirmed conference-planning assistant response.');

	await assertAssistantFeedbackReportIssueFlow(page, logChatCheckpoint, takeStepScreenshot);

	// CRITICAL: Verify exactly 2 messages in the DOM (1 user + 1 assistant).
	// This catches public-chat message bleed-through into a newly created chat.
	const userMessages = page.getByTestId('tl-msg-user');
	const assistantMessages = page.getByTestId('tl-msg-assistant');
	const userCount = await userMessages.count();
	const assistantCount = await assistantMessages.count();
	logChatCheckpoint(`Message count: ${userCount} user, ${assistantCount} assistant`);
	expect(userCount, 'Expected exactly 1 user message — no demo messages should be present').toBe(1);
	expect(assistantCount, 'Expected exactly 1 assistant message — no demo intro should bleed through').toBe(1);

	// =========================================================================
	// PHASE 2: Console warn/error check — save logs if any occurred during send
	// =========================================================================
	logChatCheckpoint(
		`Phase 2: Checking console warnings/errors after initial response. Count: ${warnErrorLogs.length}`
	);
	if (warnErrorLogs.length > 0) {
		logChatCheckpoint(
			`Saving ${warnErrorLogs.length} warn/error log(s) — phase: after_initial_response`
		);
		// Save ALL console logs (not just warn/error) together with the warn/error entries
		// so there is context for debugging.
		const artifactsDir = path.resolve(process.cwd(), 'artifacts');
		fs.mkdirSync(artifactsDir, { recursive: true });
		const allLogsPath = path.join(artifactsDir, `console-all-logs-${chatId}-after-response.txt`);
		fs.writeFileSync(allLogsPath, consoleLogs.join('\n'), 'utf8');
		logChatCheckpoint(`All console logs saved to ${allLogsPath}`);
		saveWarnErrorLogs(chatId, 'after_initial_response');
	} else {
		logChatCheckpoint('No console warnings/errors during message send phase. Skipping log save.');
	}

	// =========================================================================
	// PHASE 3: Client-side data check via window.debug.chat
	// =========================================================================
	logChatCheckpoint('Phase 3: Inspecting client-side data via window.debug.chat...');
	// The key fingerprint is compared across phases to detect key corruption
	const initialKeyFingerprint = await assertStoredOnDevice(page, chatId, 'initial', logChatCheckpoint);
	await assertChatKeyInvariants(page, chatId, 'initial', logChatCheckpoint);

	// =========================================================================
	// PHASE 4: Opened chat + message health check (initial state)
	// =========================================================================
	await assertChatDecryptedCorrectly(page, logChatCheckpoint, 'initial', chatId);

	// Verify no missing translations on the chat page
	await assertNoMissingTranslations(page);
	logChatCheckpoint('No missing translations detected.');

	await takeStepScreenshot(page, '05-initial-state-verified');

	// =========================================================================
	// PHASE 4.5: Back to the timeline → the just-created chat is there without a reload
	// =========================================================================
	logChatCheckpoint('Phase 4.5: Verifying the created chat is a card on the timeline...');
	await backToTimeline(page);
	const createdCard = cardOf(page, chatId);
	await expect(createdCard).toBeVisible({ timeout: 30000 });
	await expect(createdCard).toHaveAttribute('data-state', 'done', { timeout: 30000 });
	const cardTitle = await assertRealTitle(createdCard.locator('h3'));
	logChatCheckpoint(`Card title: "${cardTitle}" — Phase 4.5 passed.`);
	await takeStepScreenshot(page, '05a-card-on-timeline');

	// =========================================================================
	// PHASE 4.6: A second question from the timeline is a chat of its own
	// =========================================================================
	logChatCheckpoint('Phase 4.6: Asking again from the timeline...');
	const secondChatMessage = 'Reply with only: explicit new chat works';
	const secondChatId: string = await sendAsNewCard(page, await writeQuestion(page, secondChatMessage));
	expect(secondChatId, 'A question from the timeline should create a different chat').not.toBe(chatId);
	await openConversation(page, secondChatId);
	await expect(page.getByTestId('tl-msg-user')).toHaveCount(1);
	await expect(page.getByTestId('tl-msg-user').last()).toContainText(secondChatMessage, { timeout: 15000 });
	logChatCheckpoint(`The second question created chat ${secondChatId}.`);
	await takeStepScreenshot(page, '05b-second-chat');
	await deleteOpenChat(page, secondChatId, (label: string) => takeStepScreenshot(page, `cleanup-second-chat-${label}`));

	// Back to the test chat for the next phases
	await openConversation(page, chatId);

	// =========================================================================
	// PHASE 5: Tab reload — verify chat still loads without encryption errors
	// =========================================================================
	logChatCheckpoint('Phase 5: Reloading tab...');
	// Reset warn/error buffer so we only capture errors from the reload phase
	warnErrorLogs.length = 0;
	// Capture log offset — encryption assertions should only check logs from THIS phase
	const phase5LogStart = consoleLogs.length;

	// The app keeps a WebSocket and periodic telemetry requests open, so the network never goes
	// idle; readiness is asserted below on the rendered messages and title instead.
	await page.reload({ waitUntil: 'domcontentloaded' });
	logChatCheckpoint('Page reloaded with the chat open. Waiting for messages...');
	const reopened = page.getByTestId('tl-card-screen');
	await expect(reopened).toHaveAttribute('data-card-id', chatId, { timeout: 60000 });
	await expect(reopened).toHaveAttribute('data-mode', 'chat');
	await expect(page.getByTestId('tl-msg-user').first()).toBeVisible({ timeout: 30000 });

	logChatCheckpoint('Verifying chat after tab reload...');
	// Re-assert full decryption health
	await assertChatDecryptedCorrectly(page, logChatCheckpoint, 'after_reload', chatId);
	await takeStepScreenshot(page, '06-after-reload');

	// Run debug.chat again to confirm client-side data survived the reload
	logChatCheckpoint('Running debug.chat after reload...');
	// Reload must not change the key
	expect(await assertStoredOnDevice(page, chatId, 'after_reload', logChatCheckpoint)).toBe(initialKeyFingerprint);
	await assertChatKeyInvariants(page, chatId, 'after_reload', logChatCheckpoint);

	// Assert no encryption errors during the reload phase (only logs from Phase 5 onward)
	assertNoEncryptionErrors(consoleLogs.slice(phase5LogStart), chatId, logChatCheckpoint, 'after_reload');

	// Save any warn/error logs from the reload phase
	if (warnErrorLogs.length > 0) {
		logChatCheckpoint(`Saving ${warnErrorLogs.length} warn/error log(s) — phase: after_reload`);
		const artifactsDir = path.resolve(process.cwd(), 'artifacts');
		const allLogsPath = path.join(artifactsDir, `console-all-logs-${chatId}-after-reload.txt`);
		fs.writeFileSync(allLogsPath, consoleLogs.join('\n'), 'utf8');
		logChatCheckpoint(`All console logs saved to ${allLogsPath}`);
		saveWarnErrorLogs(chatId, 'after_reload');
	} else {
		logChatCheckpoint('No console warnings/errors during reload phase.');
	}

	// =========================================================================
	// PHASE 6: Logout
	// =========================================================================
	logChatCheckpoint('Phase 6: Logging out...');
	// Reset warn/error buffer for the relogin phase
	warnErrorLogs.length = 0;

	await backToTimeline(page);
	await openTimelineSettings(page);
	await page.getByTestId('tl-set-logout').click();
	logChatCheckpoint('Clicked Logout.');
	await expectSignedOutTimeline(page, 60000);
	logChatCheckpoint('Logout confirmed — login/signup interface visible.');
	await takeStepScreenshot(page, '07-logged-out');

	// =========================================================================
	// PHASE 7: Login again + navigate to the same chat
	// =========================================================================
	logChatCheckpoint('Phase 7: Logging in again...');
	// Capture log offset — encryption assertions should only check logs from THIS phase
	const phase7LogStart = consoleLogs.length;

	// Start listening before auth completes. performLogin waits after the editor is
	// visible, so subscribing after it returns can miss the Phase 1b content signal.
	const contentSyncCompletedPromise = page
		.waitForEvent('console', {
			predicate: (msg: any) =>
				msg.text().includes('phase_1b_chat_content_ready') ||
				msg.text().includes('Phase 1b complete'),
			timeout: 60000
		})
		.then(() => true)
		.catch(() => false);
	await performLogin(page, logChatCheckpoint, takeStepScreenshot, '08', `/#chat-id=${chatId}`);

	// Wait for initial content sync to complete after auth.
	// After a fresh login, phased sync re-downloads all chat data via WebSocket.
	// Phase 1a is metadata-only; messages arrive in Phase 1b. Reloading/asserting
	// before Phase 1b can produce a partial chat with only the user bubble.
	logChatCheckpoint('Waiting for Phase 1b chat content sync after re-login...');
	const contentSyncCompleted = await contentSyncCompletedPromise;
	logChatCheckpoint(`Phase 1b content sync signal detected: ${contentSyncCompleted}`);
	// The link to the chat should have opened it. If not, a person taps its card.
	const relinked = await expect(page.getByTestId('tl-card-screen'))
		.toHaveAttribute('data-card-id', chatId, { timeout: 15000 })
		.then(() => true, () => false);
	logChatCheckpoint(`The link opened the chat after the login: ${relinked}`);
	if (!relinked) {
		await expect(cardOf(page, chatId)).toBeVisible({ timeout: 30000 });
		await openConversation(page, chatId);
	}

	// This can take longer after a fresh login (key derivation + phased sync).
	await expect(page.getByTestId('tl-msg-user').first()).toBeVisible({ timeout: 30000 });
	await expect(page.getByTestId('tl-msg-assistant').last()).toContainText(CHAT_RESPONSE_MARKER, { timeout: 60000 });

	await takeStepScreenshot(page, '09-after-relogin');

	logChatCheckpoint('Verifying chat after re-login...');
	await assertChatDecryptedCorrectly(page, logChatCheckpoint, 'after_relogin', chatId);

	// Run debug.chat a third time to confirm data is intact after full logout/login cycle
	logChatCheckpoint('Running debug.chat after re-login...');
	// CRITICAL: Key fingerprint must be identical after logout/login cycle.
	// If this fails, the sync created a new key and corrupted the chat.
	expect(await assertStoredOnDevice(page, chatId, 'after_relogin', logChatCheckpoint)).toBe(initialKeyFingerprint);
	await assertChatKeyInvariants(page, chatId, 'after_relogin', logChatCheckpoint);

	// CRITICAL: Assert no encryption errors after re-login (only logs from Phase 7 onward).
	// This catches the exact bug where encryptChatForStorage created new keys
	// during phased sync after logout/login, corrupting existing messages.
	assertNoEncryptionErrors(consoleLogs.slice(phase7LogStart), chatId, logChatCheckpoint, 'after_relogin');

	// Verify no missing translations on the chat page after re-login
	await assertNoMissingTranslations(page);
	logChatCheckpoint('No missing translations after re-login.');

	// Save any warn/error logs from the relogin phase
	if (warnErrorLogs.length > 0) {
		logChatCheckpoint(`Saving ${warnErrorLogs.length} warn/error log(s) — phase: after_relogin`);
		const artifactsDir = path.resolve(process.cwd(), 'artifacts');
		const allLogsPath = path.join(artifactsDir, `console-all-logs-${chatId}-after-relogin.txt`);
		fs.writeFileSync(allLogsPath, consoleLogs.join('\n'), 'utf8');
		logChatCheckpoint(`All console logs saved to ${allLogsPath}`);
		saveWarnErrorLogs(chatId, 'after_relogin');
	} else {
		logChatCheckpoint('No console warnings/errors during re-login phase.');
	}

	await takeStepScreenshot(page, '10-relogin-state-verified');

	// =========================================================================
	// PHASE 8: Delete the chat in its menu
	// =========================================================================
	logChatCheckpoint('Phase 8: Deleting test chat...');
	await deleteOpenChat(page, chatId, (label: string) => takeStepScreenshot(page, `11-${label}`));
	logChatCheckpoint('Chat deleted successfully. Test complete.');
});
