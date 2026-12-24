/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
// proof-video: not_required reason=visual_smoke_not_needed (the current app shows nothing of the card details; the raw video shows the chat)
/**
 * Timeline card details end to end (real inference, specifications/features/timeline-card-details).
 *
 * The switch is off in the repository, so the spec is skipped there and is no proof. It runs on a
 * test source whose backend_config.dev.yml has `timeline_card_details: true` and the allowlist
 * `["*"]`:
 *   1. A reply that asks the user something brings card details with the open question; the
 *      browser stores and sends them encrypted only, and after the answer the newer details no
 *      longer hold the question. This browser announces itself without the sealed job, because
 *      only then is the readable form visible in the connection. A second, normal, empty browser
 *      then gets exactly the same ciphertext through sync.
 *   2. The browser is closed right after sending. The next one gets the details only in the sealed
 *      job, never readable, and stores them encrypted.
 * Attachments and logs carry field names, counts and flags, never message content.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import type { Browser, Page } from '@playwright/test';

const { expect, test } = require('./helpers/cookie-audit');
const {
	createIsolatedBrowserContext,
	declareTestState,
	deleteActiveChat,
	focusMessageEditor,
	loginToTestAccount,
	setChatSidebarOpen,
	startNewChat
} = require('./helpers/chat-test-helpers');
const { requireRealInference } = require('./helpers/real-inference-guard');
const { realInferenceModel } = require('./helpers/real-inference-model');
const { createSignupLogger, createStepScreenshotter, getE2EDebugUrl, getTestAccount } = require('./signup-flow-helpers');

type CardMeta = {
	v: number;
	line: string;
	doneMeans?: unknown[];
	question?: { heading: string; text: string; choices: { label: string }[] };
};
type Frames = {
	cards: { chatId: string; meta: CardMeta }[];
	/** Encrypted field names of the sealed jobs this browser opened, per chat. */
	jobs: { chatId: string; fields: string[] }[];
	sent: string[];
};

const MODEL = realInferenceModel('simple');
const BASE_URL = process.env.PLAYWRIGHT_TEST_BASE_URL || 'https://app.dev.openmates.org';
const FRESH_BROWSER = declareTestState({
	browserStorage: 'fresh',
	account: 'the synthetic account of this run, signed in again',
	chat: 'only what sync brings',
	notifications: 'account defaults',
	securityReminders: 'account defaults'
});
const TURN_TIMEOUT_MS = 240_000;
const ASK =
	'I need a one-sentence slogan for my bakery sign. Do not write it yet: first ask me which one of these three tones I want, warm, funny or elegant. You cannot continue without my answer.';
const ANSWER = 'Warm. Write the slogan now in one sentence and ask nothing else.';

/** The switch as the tested source ships it to the isolated stack. */
function cardDetailsOnForEveryone(): boolean {
	const file = path.resolve(__dirname, '../../../../backend/config/backend_config.dev.yml');
	const flags = parse(readFileSync(file, 'utf8'))?.feature_flags ?? {};
	return flags.timeline_card_details === true && (flags.timeline_card_details_allowlist ?? []).includes('*');
}

function captureFrames(page: Page): Frames {
	const frames: Frames = { cards: [], jobs: [], sent: [] };
	page.on('websocket', (socket) => {
		socket.on('framesent', ({ payload }) => frames.sent.push(String(payload)));
		socket.on('framereceived', ({ payload }) => {
			const text = String(payload);
			if (!text.includes('"post_processing_completed"') && !text.includes('"metadata_job_claimed"')) return;
			const { type, payload: body } = JSON.parse(text);
			if (type === 'metadata_job_claimed' && Array.isArray(body?.encrypted_fields)) {
				frames.jobs.push({ chatId: body.chat_id, fields: body.encrypted_fields });
			}
			if (type === 'post_processing_completed' && body?.card_meta) {
				frames.cards.push({ chatId: body.chat_id, meta: body.card_meta });
			}
		});
	});
	return frames;
}

/** Announces this browser like a device that cannot open sealed metadata jobs. */
async function withoutSealedJobs(page: Page): Promise<void> {
	await page.addInitScript(() => {
		window.WebSocket = new Proxy(window.WebSocket, {
			construct: (target, [url, ...rest]) =>
				Reflect.construct(target, [String(url).replace('chat_metadata_recovery,', ''), ...rest])
		});
	});
}

/** Writes the message, picks the test model and sends; a message that stayed a draft fails here. */
async function send(page: Page, text: string): Promise<void> {
	const before = await page.getByTestId('message-user').count();
	await focusMessageEditor(page.getByTestId('message-editor'));
	await page.keyboard.insertText(`${text} @${MODEL.query}`);
	const dropdown = page.getByTestId('mention-dropdown');
	await expect(dropdown.getByTestId('mention-result-name').filter({ hasText: MODEL.displayName }).first()).toBeVisible({ timeout: 10_000 });
	await page.keyboard.press('Tab');
	await expect(dropdown).toBeHidden({ timeout: 5_000 });
	await page.getByTestId('message-field').getByTestId('composer-send-button').click();
	await expect(page.getByTestId('message-user')).toHaveCount(before + 1, { timeout: 30_000 });
}

/** The stored ciphertext of the chat's card details in this browser, or null. */
async function storedCardMeta(page: Page, chatId: string): Promise<string | null> {
	return page.evaluate((id) => new Promise<string | null>((resolve, reject) => {
		const open = indexedDB.open('chats_db');
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const request = db.transaction('chats', 'readonly').objectStore('chats').get(id);
			request.onerror = () => { db.close(); reject(request.error); };
			request.onsuccess = () => { db.close(); resolve(request.result?.encrypted_card_meta ?? null); };
		};
	}), chatId);
}

function expectUnreadable(ciphertext: string, meta: CardMeta): void {
	for (const readable of [meta.line, meta.question?.text, meta.question?.heading, '"line"', '"question"']) {
		if (readable) expect(ciphertext.includes(readable), 'the stored card details are not readable').toBe(false);
	}
}

// contract-test: direct surface=gui.web assertions=timeline-card-details.storage.client-encrypted,timeline-card-details.generation.important-steps
test('card details hold the open question, are stored encrypted and reach a second browser', async ({ page, browser }: { page: Page; browser: Browser }, testInfo: any) => {
	test.setTimeout(900_000);
	test.skip(!cardDetailsOnForEveryone(), 'Card details are switched off in this source; run a source that has them on.');
	requireRealInference('Timeline card details', BASE_URL);
	test.skip(!getTestAccount().email, 'Test account credentials required.');
	await page.setViewportSize({ width: 1280, height: 900 });
	const log = createSignupLogger('TIMELINE_CARD_DETAILS');
	const screenshot = createStepScreenshotter(log);
	const frames = captureFrames(page);
	await withoutSealedJobs(page);
	await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
	await loginToTestAccount(page, log, screenshot);
	await setChatSidebarOpen(page, false, log);
	await startNewChat(page, log);

	let chatId = '';
	try {
		await send(page, ASK);
		await expect(page).toHaveURL(/chat-id=[a-zA-Z0-9-]+/, { timeout: 20_000 });
		chatId = page.url().match(/chat-id=([^&# ]+)/)?.[1] ?? '';
		const cards = () => frames.cards.filter((card) => card.chatId === chatId);
		await expect.poll(() => cards().length, { timeout: TURN_TIMEOUT_MS }).toBe(1);
		const asked = cards()[0].meta;
		expect(asked.v).toBe(1);
		expect(asked.line.length).toBeGreaterThan(0);
		expect(asked.question, 'a reply that asks the user holds an open question').toBeTruthy();
		expect(asked.question!.choices.length).toBeGreaterThanOrEqual(2);
		await expect.poll(() => storedCardMeta(page, chatId), { timeout: 30_000 }).not.toBeNull();
		const first = (await storedCardMeta(page, chatId))!;
		expectUnreadable(first, asked);
		await testInfo.attach('01-question', { body: await page.screenshot(), contentType: 'image/png' });

		await send(page, ANSWER);
		await expect.poll(() => cards().length, { timeout: TURN_TIMEOUT_MS }).toBe(2);
		const answered = cards()[1].meta;
		expect(answered.question, 'the answered question is closed').toBeFalsy();
		await expect.poll(() => storedCardMeta(page, chatId), { timeout: 30_000 }).not.toBe(first);
		const second = (await storedCardMeta(page, chatId))!;
		expectUnreadable(second, answered);

		const writes = frames.sent.filter((frame) => frame.includes('"encrypted_card_meta"'));
		expect(writes.some((frame) => frame.includes(second)), 'the ciphertext was sent to the server').toBe(true);
		for (const meta of [asked, answered]) {
			expect(frames.sent.some((frame) => frame.includes(meta.line)), 'no readable card line leaves the device').toBe(false);
		}
		await testInfo.attach('card-details-shape', {
			body: JSON.stringify({
				turns: cards().map(({ meta }) => ({ fields: Object.keys(meta).sort(), choices: meta.question?.choices.length ?? 0 })),
				writes: writes.length
			}),
			contentType: 'application/json'
		});

		const other = await createIsolatedBrowserContext(browser, FRESH_BROWSER, { viewport: { width: 1280, height: 900 } });
		try {
			const fresh = await other.newPage();
			await fresh.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
			await loginToTestAccount(fresh, log, createStepScreenshotter(log));
			await expect.poll(() => storedCardMeta(fresh, chatId), { timeout: 90_000 }).toBe(second);
		} finally {
			await other.close();
		}
		await testInfo.attach('02-answered', { body: await page.screenshot(), contentType: 'image/png' });
	} finally {
		if (chatId) {
			await deleteActiveChat(page, log).catch((error: unknown) => log(`Cleanup could not delete the chat: ${String(error)}`));
		}
	}
});

// contract-test: direct surface=gui.web assertions=timeline-card-details.recovery.sealed-job,timeline-card-details.storage.client-encrypted
test('card details of a turn that ends while no browser is open wait in the sealed job', async ({ browser }: { browser: Browser }, testInfo: any) => {
	test.setTimeout(900_000);
	test.skip(!cardDetailsOnForEveryone(), 'Card details are switched off in this source; run a source that has them on.');
	requireRealInference('Timeline card details', BASE_URL);
	test.skip(!getTestAccount().email, 'Test account credentials required.');
	const log = createSignupLogger('TIMELINE_CARD_DETAILS_OFFLINE');
	const open = async () => {
		const context = await createIsolatedBrowserContext(browser, FRESH_BROWSER, { viewport: { width: 1280, height: 900 } });
		const page = await context.newPage();
		const frames = captureFrames(page);
		await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
		await loginToTestAccount(page, log, createStepScreenshotter(log));
		return { context, page, frames };
	};

	const sender = await open();
	await setChatSidebarOpen(sender.page, false, log);
	await startNewChat(sender.page, log);
	await send(sender.page, ASK);
	await expect(sender.page).toHaveURL(/chat-id=[a-zA-Z0-9-]+/, { timeout: 20_000 });
	const chatId = sender.page.url().match(/chat-id=([^&# ]+)/)?.[1] ?? '';
	await expect(sender.page.getByTestId('message-user').last().getByText('Sending...')).not.toBeVisible({ timeout: 30_000 });
	await sender.context.close();
	expect(sender.frames.jobs.some((job) => job.fields.includes('encrypted_card_meta')), 'the turn was still running when the browser closed').toBe(false);
	// Nothing is connected now, so there is no event to wait for: give the whole turn time to end.
	await new Promise((resolve) => setTimeout(resolve, 90_000));

	const next = await open();
	try {
		await expect.poll(
			() => next.frames.jobs.some((job) => job.chatId === chatId && job.fields.includes('encrypted_card_meta')),
			{ timeout: 120_000 }
		).toBe(true);
		await expect.poll(() => storedCardMeta(next.page, chatId), { timeout: 60_000 }).not.toBeNull();
		const stored = (await storedCardMeta(next.page, chatId))!;
		expect(stored.includes('"line"'), 'the stored card details are not readable').toBe(false);
		expect(next.frames.cards, 'a browser that opens the sealed job gets nothing readable').toHaveLength(0);
		expect(next.frames.sent.some((frame) => frame.includes('"metadata_job_persist"') && frame.includes('"encrypted_card_meta"'))).toBe(true);
		await testInfo.attach('03-next-browser', { body: await next.page.screenshot(), contentType: 'image/png' });
	} finally {
		await next.page.goto(getE2EDebugUrl(`/#chat-id=${chatId}`), { waitUntil: 'domcontentloaded' }).catch(() => undefined);
		await deleteActiveChat(next.page, log).catch((error: unknown) => log(`Cleanup could not delete the chat: ${String(error)}`));
		await next.context.close();
	}
});
