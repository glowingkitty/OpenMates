/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
// proof-video: not_required reason=visual_smoke_not_needed (the raw Playwright video and attached screenshots show the titles)
/**
 * Short chat titles, and a title the person wrote stays (real-inference proof).
 *
 * Runs in the `real_inference` CI group with real answers and real title generation.
 *   1. A new chat gets a title of at most three words.
 *   2. Renamed by hand, then asked about something else: the finished answer changes nothing.
 *   3. A second, freshly signed-in browser shows the same title.
 *   4. The same change of topic in a chat nobody renamed is the comparison; its title may change.
 * Both chats are deleted afterwards.
 */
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

const MODEL = realInferenceModel('simple');
const BASE_URL = process.env.PLAYWRIGHT_TEST_BASE_URL || 'https://app.dev.openmates.org';
const FIRST_QUESTION = 'How long do I boil eggs? One sentence, please.';
const OTHER_TOPIC =
	'Forget the eggs, this chat is now only about something else: which night trains run from Berlin to Paris, and how do I book one? Two sentences, please.';
const OWN_TITLE = "Mum's birthday";
const MAX_SEND_PRESSES = 3;
const TURN_FRAMES = ['chat_turn_admit', 'chat_turn_preflight', 'chat_message_added'];

type Finished = { chat_id?: string; updated_chat_title?: string };

/** Finished-answer events of this page; the title a client would store travels in them. */
function finishedAnswers(page: Page): Finished[] {
	const seen: Finished[] = [];
	page.on('websocket', (socket) =>
		socket.on('framereceived', ({ payload }) => {
			if (typeof payload !== 'string' || !payload.includes('post_processing_completed')) return;
			const frame = JSON.parse(payload) as { type?: string; payload?: Finished };
			if (frame.type === 'post_processing_completed') seen.push(frame.payload ?? {});
		})
	);
	return seen;
}

/** Counts the messages this page really handed to the server. */
function countSentTurns(page: Page): () => number {
	let count = 0;
	page.on('websocket', (socket) =>
		socket.on('framesent', ({ payload }) => {
			if (typeof payload !== 'string' || !TURN_FRAMES.some((type) => payload.includes(`"${type}"`))) return;
			if (TURN_FRAMES.includes((JSON.parse(payload) as { type?: string }).type ?? '')) count += 1;
		})
	);
	return () => count;
}

/** Writes the message, picks the test model and sends it. */
async function send(page: Page, text: string, sentTurns: () => number, log: (message: string) => void): Promise<void> {
	const before = await page.getByTestId('message-user').count();
	await focusMessageEditor(page.getByTestId('message-editor'));
	await page.keyboard.insertText(`${text} @${MODEL.query}`);
	const dropdown = page.getByTestId('mention-dropdown');
	await expect(dropdown.getByTestId('mention-result-name').filter({ hasText: MODEL.displayName }).first()).toBeVisible({ timeout: 10_000 });
	await page.keyboard.press('Tab');
	await expect(dropdown).toBeHidden({ timeout: 5_000 });
	const field = page.getByTestId('message-field');
	// The app refuses a send for example when the server has no AI models set up, and keeps the words
	// in the field. Like a person this presses Send again; every refused press is in the result.
	for (let press = 1; ; press += 1) {
		const already = sentTurns();
		await field.getByTestId('composer-send-button').click();
		// The field can be empty for a moment and get its words back, so only the sent frame counts.
		if (await expect.poll(sentTurns, { timeout: 15_000 }).toBeGreaterThan(already).then(() => true, () => false)) break;
		const refused = await page.evaluate(() => {
			type SendDebug = { step?: string; details?: { reason?: string; stepsBeforeRelease?: string[] } };
			const debug = (window as Window & { __openmatesLastSendDebug?: SendDebug }).__openmatesLastSendDebug;
			return [debug?.step, debug?.details?.reason, ...(debug?.details?.stepsBeforeRelease ?? [])].filter(Boolean).join(' > ');
		});
		test.info().annotations.push({ type: 'send-refused', description: `press ${press}: ${refused || 'no step recorded'}` });
		log(`Send ${press} did not leave the browser; steps: ${refused || 'none recorded'}`);
		if (press === MAX_SEND_PRESSES) throw new Error(`Message not sent after ${press} presses; steps: ${refused || 'none recorded'}`);
	}
	await expect(page.getByTestId('message-user')).toHaveCount(before + 1, { timeout: 30_000 });
}

const chatIdOf = (page: Page): string => page.url().match(/chat-id=([a-zA-Z0-9-]+)/)?.[1] ?? '';

// contract-test: direct surface=gui.web assertions=chats.title.short,chats.title.person-wins
test('a new chat gets a short title and a renamed chat keeps its own', async ({ page, browser }: { page: Page; browser: Browser }, testInfo: any) => {
	// Two attempts have to fit into the 20 minutes of the job.
	test.setTimeout(540_000);
	page.setDefaultTimeout(30_000);
	requireRealInference('Chat titles', BASE_URL);
	test.skip(!getTestAccount().email, 'Test account credentials required.');
	const log = createSignupLogger('CHAT_TITLES');
	const screenshot = createStepScreenshotter(log);
	const finished = finishedAnswers(page);
	const sentTurns = countSentTurns(page);
	const title = page.getByTestId('chat-header-title');
	const chats: string[] = [];

	const ask = async (question: string): Promise<Finished> => {
		const before = finished.length;
		await send(page, question, sentTurns, log);
		await expect.poll(() => finished.slice(before).length, { timeout: 240_000 }).toBeGreaterThan(0);
		return finished[finished.length - 1];
	};
	const openTitledChat = async (): Promise<string> => {
		await startNewChat(page, log);
		await ask(FIRST_QUESTION);
		await expect(title).toHaveText(/\S/, { timeout: 60_000 });
		chats.push(chatIdOf(page));
		return ((await title.textContent()) ?? '').trim();
	};

	await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
	await loginToTestAccount(page, log, screenshot);
	await setChatSidebarOpen(page, false, log);

	try {
		const generated = await openTitledChat();
		log(`Generated title: "${generated}" (${generated.length} characters)`);
		expect(generated.split(/\s+/).length).toBeLessThanOrEqual(3);
		expect(generated).not.toMatch(/\.$|^question\b/i);
		await testInfo.attach('01-short-title', { body: await page.screenshot(), contentType: 'image/png' });

		// The pencil only shows on hover; clicking the title itself opens the field on every device.
		await title.click();
		await page.getByTestId('workspace-detail-title-input').fill(OWN_TITLE);
		await page.getByTestId('workspace-detail-title-input').press('Enter');
		await expect(title).toHaveText(OWN_TITLE);

		const answer = await ask(OTHER_TOPIC);
		expect(answer.updated_chat_title ?? '').toBe('');
		await expect(title).toHaveText(OWN_TITLE);
		await testInfo.attach('02-own-title-after-new-topic', { body: await page.screenshot(), contentType: 'image/png' });

		const context = await createIsolatedBrowserContext(
			browser,
			declareTestState({
				auth: 'signs in again', browserStorage: 'fresh', account: 'the same test account',
				chat: 'the renamed chat', notifications: 'default', securityReminders: 'dismissed'
			})
		);
		try {
			const second = await context.newPage();
			await second.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
			await loginToTestAccount(second, log, screenshot);
			await second.goto(getE2EDebugUrl(`/#chat-id=${chats[0]}`), { waitUntil: 'domcontentloaded' });
			await expect(second.getByTestId('chat-header-title')).toHaveText(OWN_TITLE, { timeout: 60_000 });
			await testInfo.attach('03-second-device', { body: await second.screenshot(), contentType: 'image/png' });
		} finally {
			await context.close();
		}

		const untouched = await openTitledChat();
		const moved = await ask(OTHER_TOPIC);
		log(`Never renamed: "${untouched}" -> "${moved.updated_chat_title ?? 'unchanged'}"`);
	} finally {
		for (const id of chats.filter(Boolean)) {
			await page.goto(getE2EDebugUrl(`/#chat-id=${id}`), { waitUntil: 'domcontentloaded' });
			await deleteActiveChat(page, log).catch((error: unknown) => log(`Cleanup could not delete a chat: ${String(error)}`));
		}
	}
});
