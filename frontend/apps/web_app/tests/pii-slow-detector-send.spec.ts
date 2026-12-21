// proof-video: not_required reason=visual_smoke_not_needed
/* eslint-disable @typescript-eslint/no-require-imports */
// @privacy-promise: pii-placeholder-substitution
export {};

/**
 * A send waits for the local name and address detector, however slow the device.
 *
 * Owner decision 2026-11-20 (TASK-6594): while the detector is still working the
 * message waits and is never sent before personal data is replaced; when the
 * detector fails the message is not sent and the user sees a short notice to
 * try again. A CPU-only browser used to miss the 2.5 s scan budget and send the
 * name and the street address as written.
 *
 * Owner-approved design 2026-12-16 (nothing replaced unseen): when the send-time
 * scan finds personal data that was not highlighted yet (a slow or cold model
 * found the name only now), the send stops, the new finds are highlighted and
 * marked "new", and the user's next Send sends the message with them replaced.
 *
 * The real model runs in the browser. Its worker is served with a short prefix
 * that delays (or fails) every model reply, so slowness is deterministic:
 * - slow: every model reply waits SLOW_REPLY_MS; the send must still carry
 *   placeholders for name, address, email and phone, and nothing raw leaves.
 * - failing: scan replies are errors; nothing is sent, the notice appears and
 *   the draft stays in the composer.
 * - fast: no delay; after a first (cold) send the second send leaves within seconds.
 */

const { test, expect } = require('./helpers/cookie-audit');
const {
	createSignupLogger,
	archiveExistingScreenshots,
	createStepScreenshotter,
	getTestAccount,
	withMockMarker
} = require('./signup-flow-helpers');
const { loginToTestAccount, startNewChat, deleteActiveChat, fillMessageEditor } = require('./helpers/chat-test-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');

const { email: TEST_EMAIL, password: TEST_PASSWORD, otpKey: TEST_OTP_KEY } = getTestAccount();

const WORKER = '/pii-runtime/redact-4.1.0-litert-2.6.0/worker.js';
const PREVIEW_BUDGET_MS = 2_500;
const SLOW_REPLY_MS = 4_000;
// Synthetic co-speaker; none of these strings may leave the browser raw.
const RAW_PERSONAL_DATA = ['Jonas', 'Albrecht', 'Lindenstrasse', 'jonas.albrecht@example.org', '23456789'];
const MESSAGE =
	"Please help me polish this talk proposal. Talk proposal draft: 'Private by default: building an AI " +
	"assistant that never sees your secrets'. Speakers: me and my co-speaker Jonas Albrecht " +
	'(jonas.albrecht@example.org, +49 151 23456789, Lindenstrasse 12, 10969 Berlin). Length: 25 minutes plus Q&A.';

const FOLLOW_UP =
	'Also draft a short bio for my co-speaker Jonas Albrecht (jonas.albrecht@example.org, +49 151 23456789, ' +
	'Lindenstrasse 12, 10969 Berlin) for the same proposal.';

type DetectorMode = 'slow' | 'failing';

/** Worker prefix: tracks load/scan request ids and delays or fails their replies only. */
function detectorPrefix(mode: DetectorMode): string {
	return `(() => {
  const kinds = new Map();
  self.addEventListener('message', ({ data }) => {
    if (data && (data.kind === 'load' || data.kind === 'scan')) kinds.set(data.id, data.kind);
  });
  const post = self.postMessage.bind(self);
  self.postMessage = (message, transfer) => {
    const kind = message && typeof message === 'object' && !('kind' in message) ? kinds.get(message.id) : undefined;
    if (!kind) return transfer === undefined ? post(message) : post(message, transfer);
    const reply = ${mode === 'failing' ? "kind === 'scan' ? { id: message.id, error: true } : message" : 'message'};
    setTimeout(() => post(reply), ${mode === 'slow' ? SLOW_REPLY_MS : 0});
  };
})();
`;
}

async function serveDetector(page: any, mode: DetectorMode): Promise<void> {
	await page.route(`**${WORKER}`, async (route: any) => {
		const response = await route.fetch();
		await route.fulfill({ response, body: detectorPrefix(mode) + (await response.text()) });
	});
}

/** Every client→server text that could carry the message: WS frames and request bodies. */
function recordOutgoing(page: any) {
	const outgoing: string[] = [];
	const turns: Array<{ at: number; content: string }> = [];
	// Content-free detector and send-check decisions, echoed into the test output for diagnosis.
	page.on('console', (message: any) => {
		const text = message.text();
		if (text.startsWith('[webPII]') || text.startsWith('[MessageInput]')) console.log(`[browser ${message.type()}] ${text.slice(0, 300)}`);
	});
	page.on('websocket', (socket: any) => {
		socket.on('framesent', ({ payload }: { payload: string }) => {
			const text = payload.toString();
			outgoing.push(text);
			try {
				const frame = JSON.parse(text);
				if (frame.type === 'chat_turn_admit' || frame.type === 'chat_turn_preflight') {
					const content = frame.payload?.inference_request?.message?.content;
					if (typeof content === 'string') turns.push({ at: Date.now(), content });
				}
			} catch { /* Non-JSON transport frames are unrelated. */ }
		});
	});
	page.on('request', (request: any) => {
		const body = request.postData();
		if (body) outgoing.push(body);
	});
	return { outgoing, turns };
}

/** Chat ids whose local row holds draft ciphertext; never reads the draft itself. */
function draftChatIds(page: any): Promise<string[]> {
	return page.evaluate(() => new Promise<string[]>((resolve) => {
		const open = indexedDB.open('chats_db');
		open.onerror = () => resolve([]);
		open.onsuccess = () => {
			const db = open.result;
			const request = db.transaction('chats', 'readonly').objectStore('chats').getAll();
			request.onsuccess = () => {
				db.close();
				const rows = (request.result || []) as Array<Record<string, unknown>>;
				resolve(rows.filter((row) => typeof row.encrypted_draft_md === 'string' && row.encrypted_draft_md !== '')
					.map((row) => String(row.chat_id)));
			};
			request.onerror = () => { db.close(); resolve([]); };
		};
	}));
}

/** A blocked send keeps its draft in a chat that never got a URL; emptying the composer deletes it. */
async function clearKeptDraft(page: any, draftsBefore: string[]): Promise<void> {
	const editor = page.getByTestId('message-editor').last();
	await editor.click();
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.press('Backspace');
	await expect.poll(async () => (await draftChatIds(page)).filter((id) => !draftsBefore.includes(id)), {
		message: "emptying the composer removes this test's kept draft", timeout: 30000,
	}).toEqual([]);
}

async function typeMessage(page: any, message: string = MESSAGE): Promise<any> {
	const editor = page.getByTestId('message-editor').last();
	await expect(editor).toBeVisible({ timeout: 10000 });
	// CI answers from the committed PII send fixture; on dev the real model answers.
	await fillMessageEditor(page, editor, withMockMarker(message, 'pii_detection_send'));
	// The composer has processed the draft once its basic check marks the email.
	await expect(page.locator('[data-testid="pii-highlight"][data-pii-type="EMAIL"]').first()).toBeVisible({ timeout: 15000 });
	await expect(page.locator('[data-action="send-message"]')).toBeVisible({ timeout: 10000 });
	return editor;
}

/**
 * Presses Send until the message leaves. A send-time find the user had not seen
 * stops the first press and is highlighted as new (nothing is replaced unseen);
 * the next press is the user's confirmation.
 */
async function sendConfirmingNewFinds(page: any, turns: Array<unknown>, expectedTurns: number, timeout = 180000): Promise<boolean> {
	await page.locator('[data-action="send-message"]').click();
	const newFinds = page.locator('[data-testid="pii-highlight"][data-pii-new="true"]');
	await expect.poll(async () => turns.length >= expectedTurns || (await newFinds.count()) > 0, {
		timeout, message: 'the send either leaves or shows what it found that was not highlighted',
	}).toBe(true);
	if (turns.length >= expectedTurns) return false;
	expect(turns.length, 'a held send must not leave').toBe(expectedTurns - 1);
	await page.locator('[data-action="send-message"]').click();
	await expect.poll(() => turns.length, { timeout, message: 'the confirmed send leaves' }).toBe(expectedTurns);
	return true;
}

function expectNothingRawLeft(outgoing: string[]): void {
	for (const needle of RAW_PERSONAL_DATA) {
		expect(outgoing.filter((text) => text.includes(needle)), `"${needle}" must never leave the browser`).toEqual([]);
	}
}

// Each test deletes its chat; this only cleans up after a test that failed before that.
test.afterEach(async ({ page }: { page: any }) => {
	if (!/chat-id=/.test(page.url())) return;
	const log = createSignupLogger('PII_DETECTOR_CLEANUP');
	await deleteActiveChat(page, log, createStepScreenshotter(log, { filenamePrefix: 'pii-detector-cleanup' }), 'pii-detector-cleanup');
});

// contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.web.local-bounded-inference
test('a slow detector delays the send until name and address are replaced', async ({ page }: { page: any }, testInfo: any) => {
	test.slow();
	test.setTimeout(300000);
	const logCheckpoint = createSignupLogger('PII_SLOW_DETECTOR');
	const takeStepScreenshot = createStepScreenshotter(logCheckpoint, { filenamePrefix: 'pii-slow-detector' });
	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);
	await serveDetector(page, 'slow');
	const { outgoing, turns } = recordOutgoing(page);

	await archiveExistingScreenshots(logCheckpoint);
	await loginToTestAccount(page, logCheckpoint, takeStepScreenshot);
	await startNewChat(page, logCheckpoint);
	await typeMessage(page);
	await takeStepScreenshot(page, 'typed-before-detector-finished');

	// Send at once, before the slowed model has marked anything.
	const sentAt = Date.now();
	await page.locator('[data-action="send-message"]').click();
	await page.waitForTimeout(PREVIEW_BUDGET_MS + 500);
	expect(turns, 'the message must still wait after the old 2.5 s budget').toEqual([]);
	await takeStepScreenshot(page, 'waiting-for-detector');

	// The slowed model finds the name only now: the send stops and highlights it as new.
	const newFinds = page.locator('[data-testid="pii-highlight"][data-pii-new="true"]');
	await expect(newFinds.first(), 'the send-time finds are highlighted as new').toBeVisible({ timeout: 180000 });
	await expect(page.locator('[data-testid="pii-highlight"][data-pii-type="PERSON_NAME"]').first()).toBeVisible();
	expect(turns, 'nothing leaves before the user has seen the new finds').toEqual([]);
	// Seen means painted: the held finds carry the highlight colour and the "new" outline.
	const nameHighlight = page.locator('[data-testid="pii-highlight"][data-pii-type="PERSON_NAME"]').first();
	const paint = await nameHighlight.evaluate((element: HTMLElement) => {
		const style = getComputedStyle(element);
		return { background: style.backgroundColor, outline: style.outlineStyle, isNew: element.classList.contains('new') };
	});
	console.log(`Held name highlight paint: ${JSON.stringify(paint)}`);
	expect(paint.background, 'the held name is visibly highlighted').not.toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/);
	expect(paint.isNew && paint.outline !== 'none', 'the held name is marked as new').toBe(true);
	await testInfo.attach('held-with-new-finds', { body: await page.getByTestId('message-editor').last().screenshot(), contentType: 'image/png' });
	await takeStepScreenshot(page, 'held-with-new-finds');
	await page.locator('[data-action="send-message"]').click();
	await expect.poll(() => turns.length, { timeout: 180000, message: 'the confirmed message is sent' })
		.toBeGreaterThan(0);
	const waitedMs = turns[0].at - sentAt;
	logCheckpoint(`Message left ${waitedMs} ms after send (each model reply delayed ${SLOW_REPLY_MS} ms).`);
	expect(waitedMs).toBeGreaterThan(SLOW_REPLY_MS);
	expect(turns[0].content).toMatch(/\[EMAIL_\w+\]/);
	expect(turns[0].content).toMatch(/\[PHONE_\w+\]/);
	expectNothingRawLeft(outgoing);

	const userMessage = page.getByTestId('message-user').last();
	await expect(userMessage).toBeVisible({ timeout: 30000 });
	await userMessage.scrollIntoViewIfNeeded();
	await takeStepScreenshot(page, 'sent-with-placeholders');

	await deleteActiveChat(page, logCheckpoint, takeStepScreenshot, 'pii-slow-detector-cleanup');
	expectNothingRawLeft(outgoing);
});

// contract-test: supporting surface=gui.web assertions=pii.composer.highlight-choices,pii.composer.nothing-replaced-unseen
test('keep all on a held send sends the kept values as typed on the next press', async ({ page }: { page: any }) => {
	test.slow();
	test.setTimeout(300000);
	const logCheckpoint = createSignupLogger('PII_KEEP_ALL_HELD');
	const takeStepScreenshot = createStepScreenshotter(logCheckpoint, { filenamePrefix: 'pii-keep-all-held' });
	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);
	await serveDetector(page, 'slow');
	const { turns } = recordOutgoing(page);

	await archiveExistingScreenshots(logCheckpoint);
	await loginToTestAccount(page, logCheckpoint, takeStepScreenshot);
	await startNewChat(page, logCheckpoint);
	await typeMessage(page);
	// Send before the slowed model has marked anything: the send-time finds are held as new.
	await page.locator('[data-action="send-message"]').click();
	const newFinds = page.locator('[data-testid="pii-highlight"][data-pii-new="true"]');
	await expect(newFinds.first(), 'the send-time finds are highlighted as new').toBeVisible({ timeout: 180000 });
	expect(turns, 'a held send must not leave').toEqual([]);
	await takeStepScreenshot(page, 'held-before-keep-all');

	// "Keep all": every highlight clears, and the next press sends without holding again.
	await page.getByTestId('undo-all-btn').click();
	await expect(page.locator('[data-testid="pii-highlight"]')).toHaveCount(0, { timeout: 10000 });
	await takeStepScreenshot(page, 'after-keep-all');
	await page.locator('[data-action="send-message"]').click();
	await expect.poll(async () => turns.length > 0 || (await newFinds.count()) > 0, {
		timeout: 180000, message: 'after Keep all the send leaves or is held again',
	}).toBe(true);
	expect(await newFinds.count(), 'kept values must not be held a second time').toBe(0);
	await expect.poll(() => turns.length, { timeout: 30000 }).toBe(1);
	// Kept means sent as typed: no placeholder for the kept name and email.
	expect(turns[0].content).toContain('Jonas Albrecht');
	expect(turns[0].content).toContain('jonas.albrecht@example.org');
	expect(turns[0].content).not.toMatch(/\[(PERSON_NAME|EMAIL)_\w+\]/);
	const userMessage = page.getByTestId('message-user').last();
	await expect(userMessage).toBeVisible({ timeout: 30000 });
	await takeStepScreenshot(page, 'sent-as-typed-after-keep-all');

	await deleteActiveChat(page, logCheckpoint, takeStepScreenshot, 'pii-keep-all-held-cleanup');
});

// contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.web.local-bounded-inference
test('a failing detector blocks the send, keeps the draft and asks to try again', async ({ page }: { page: any }) => {
	test.slow();
	test.setTimeout(240000);
	const logCheckpoint = createSignupLogger('PII_FAILING_DETECTOR');
	const takeStepScreenshot = createStepScreenshotter(logCheckpoint, { filenamePrefix: 'pii-failing-detector' });
	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);
	await serveDetector(page, 'failing');
	const { outgoing, turns } = recordOutgoing(page);

	await archiveExistingScreenshots(logCheckpoint);
	await loginToTestAccount(page, logCheckpoint, takeStepScreenshot);
	await startNewChat(page, logCheckpoint);
	const draftsBefore = await draftChatIds(page);
	const editor = await typeMessage(page);
	await page.locator('[data-action="send-message"]').click();

	await expect(page.getByText('Your message was not sent', { exact: false }).first()).toBeVisible({ timeout: 120000 });
	await expect(editor).toContainText('Jonas Albrecht', { timeout: 10000 });
	await takeStepScreenshot(page, 'blocked-with-notice');
	// Pressing send again retries the detector; it fails again, so still nothing leaves.
	await page.locator('[data-action="send-message"]').click();
	await page.waitForTimeout(5000);
	expect(turns).toEqual([]);
	expectNothingRawLeft(outgoing);
	await expect(editor).toContainText('Jonas Albrecht');
	await takeStepScreenshot(page, 'still-blocked-after-retry');
	// The kept draft belongs to a chat that never got a URL, so there is no chat to delete: empty the composer.
	await clearKeptDraft(page, draftsBefore);
	expectNothingRawLeft(outgoing);
});

// contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.web.local-bounded-inference
test('with a warm detector the protected send still leaves quickly', async ({ page }: { page: any }) => {
	test.slow();
	test.setTimeout(300000);
	const logCheckpoint = createSignupLogger('PII_FAST_DETECTOR');
	const takeStepScreenshot = createStepScreenshotter(logCheckpoint, { filenamePrefix: 'pii-fast-detector' });
	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);
	const { outgoing, turns } = recordOutgoing(page);

	await archiveExistingScreenshots(logCheckpoint);
	await loginToTestAccount(page, logCheckpoint, takeStepScreenshot);
	await startNewChat(page, logCheckpoint);
	// The first send downloads and starts the model (cold); it may take a while.
	await typeMessage(page);
	const coldHeld = await sendConfirmingNewFinds(page, turns, 1);
	logCheckpoint(`Cold send ${coldHeld ? 'was held once to show new finds, then confirmed' : 'left directly'}.`);
	await expect(page.getByTestId('message-user').last()).toBeVisible({ timeout: 30000 });
	logCheckpoint(`Cold send left after the model started.`);

	// The second send in the same chat uses the warm model. The user waits for the
	// detector until the protected message appears in the chat; the turn itself may
	// then queue behind a still-running answer (for example a focus mode countdown),
	// which says nothing about the detector.
	await expect(page.getByTestId('message-assistant').last()).toBeVisible({ timeout: 60000 });
	await typeMessage(page, FOLLOW_UP);
	await takeStepScreenshot(page, 'second-message-typed');
	const userMessages = page.getByTestId('message-user');
	const sentAt = Date.now();
	await page.locator('[data-action="send-message"]').click();
	await expect(userMessages).toHaveCount(2, { timeout: 30000 });
	await expect(userMessages.last()).toContainText(/\[EMAIL_\w+\]/, { timeout: 30000 });
	const waitedMs = Date.now() - sentAt;
	logCheckpoint(`Warm send was protected and shown after ${waitedMs} ms.`);
	// CI runners have slow shared CPUs; dev reports the real number on a normal device.
	expect(waitedMs).toBeLessThan(10000);
	await expect.poll(() => turns.length, { timeout: 240000, message: 'the protected follow-up leaves' }).toBe(2);
	expect(turns[1].content).toMatch(/\[EMAIL_\w+\]/);
	await takeStepScreenshot(page, 'sent-quickly');
	await deleteActiveChat(page, logCheckpoint, takeStepScreenshot, 'pii-fast-detector-cleanup');
	expectNothingRawLeft(outgoing);
});
