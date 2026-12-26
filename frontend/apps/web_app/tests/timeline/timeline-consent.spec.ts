// proof-video: not_required reason=development_preview_route
/**
 * /dev/timeline: the one-time consent of the one conversation, end to end
 * (specifications/features/chat-awareness, chat-awareness.consent.no-implicit-discovery;
 * wire contract section 3), with a real signed-in test account, real server and database.
 *
 * Covers: before a yes nothing that is sent names another chat; the yes is stored and survives a
 * reload; then the question "which card is meant" carries the titles of the fitting chats and no
 * id, line or summary; without a decision the sentence starts a chat of its own and no existing one
 * is written into (the model's choice itself: real-inference-timeline-route.spec.ts); a second browser opens the same conversation, is asked itself and names no
 * chat; its No ends the consent everywhere. The message itself never carries chat records.
 *
 * The consent is stored by the Rust data service: run it with `--data-layer rust`.
 * The switch is off in the repository, so the spec is skipped there and is no proof. It runs on
 * a test source whose backend_config.dev.yml has `timeline_orchestrator: true` and the allowlist
 * `["*"]`. Attachments carry field names and counts, never message content.
 */
/* eslint-disable @typescript-eslint/no-require-imports -- Existing shared helpers use CommonJS. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import type { Browser, Page, TestInfo } from '@playwright/test';

const { expect, test } = require('../helpers/cookie-audit');
const { createIsolatedBrowserContext, declareTestState, loginToTestAccount, sendMessage } = require('../helpers/chat-test-helpers');
const { getE2EDebugUrl, withMockMarker } = require('../signup-flow-helpers');

const QUESTION = 'What is the capital of France?';
/** Fits the other chat, so that its title is among the ones the question names. */
const ABOUT_MY_CHATS = 'In which of my chats did I ask about the capital of France?';
const SECOND_BROWSER = declareTestState({
	browserStorage: 'fresh',
	account: 'the synthetic account of this run, signed in again',
	chat: 'only what sync brings',
	notifications: 'account defaults',
	securityReminders: 'account defaults'
});
const ALLOWED_FIELDS = ['line', 'project', 'title'];

type RouteCard = Record<string, unknown> & { title: string; line: string };
type Question = { chat_id: string; route: { open_card: RouteCard | null; cards: RouteCard[] } };
type Consent = { state: string; orchestrator_chat_id: string | null };
type Frames = { questions: Question[]; records: number; consents: Consent[] };

/** The switch as the tested source ships it to the isolated stack. */
function orchestratorOnForEveryone(): boolean {
	const file = path.resolve(__dirname, '../../../../../backend/config/backend_config.dev.yml');
	const flags = parse(readFileSync(file, 'utf8'))?.feature_flags ?? {};
	return flags.timeline_orchestrator === true && (flags.timeline_card_details_allowlist ?? []).includes('*');
}

function captureFrames(page: Page): Frames {
	const frames: Frames = { questions: [], records: 0, consents: [] };
	page.on('websocket', (socket) => {
		socket.on('framesent', ({ payload }) => {
			const text = String(payload);
			if (text.includes('"orchestrator_chat_records"')) frames.records += 1;
			if (!text.includes('"orchestrator_route_get"')) return;
			const message = JSON.parse(text);
			if (message.type === 'orchestrator_route_get') frames.questions.push(message.payload);
		});
		socket.on('framereceived', ({ payload }) => {
			const text = String(payload);
			if (!text.includes('"orchestrator_consent"')) return;
			const message = JSON.parse(text);
			if (message.type === 'orchestrator_consent') frames.consents.push(message.payload);
		});
	});
	return frames;
}

async function openTimeline(page: Page): Promise<void> {
	await page.goto('/dev/timeline?day=day&theme=light', { waitUntil: 'domcontentloaded' });
	await expect(page.getByTestId('tl-conversation-handle')).toBeVisible({ timeout: 45_000 });
}

async function openConversation(page: Page): Promise<void> {
	if (await page.getByTestId('tl-conversation').isVisible()) return;
	await page.getByTestId('tl-conversation-handle').click();
	await expect(page.getByTestId('tl-conversation')).toBeVisible();
}

async function closeConversation(page: Page): Promise<void> {
	await page.getByTestId('tl-conversation-grab').click();
	await expect(page.getByTestId('tl-conversation')).toHaveCount(0);
}

/**
 * Types into the open conversation. It is opened first: words typed on the timeline itself start a
 * chat of their own. What was said before is on this device by then.
 */
async function send(page: Page, turnsBefore: number, words: string): Promise<void> {
	await openConversation(page);
	await expect(page.getByTestId('tl-conversation-user')).toHaveCount(turnsBefore, { timeout: 60_000 });
	if (!(await page.getByTestId('tl-field').isVisible())) await page.getByTestId('tl-type').click();
	await page.getByTestId('tl-field').click();
	await page.keyboard.insertText(withMockMarker(words, 'chat_flow_capital', 'fast'));
	await page.getByTestId('tl-send').click();
}

/** Says something the conversation answers itself. */
async function say(page: Page, turns: number): Promise<void> {
	await send(page, turns - 1, QUESTION);
	await expect(page.getByTestId('tl-conversation-user')).toHaveCount(turns, { timeout: 30_000 });
	await expect(page.getByTestId('tl-conversation-answer')).toHaveCount(turns, { timeout: 60_000 });
}

/** The chats the timeline shows, by id; the large card under Now is one of them. */
async function shownChats(page: Page): Promise<string[]> {
	const ids = await page.getByTestId('tl-card').evaluateAll((cards) => cards.map((card) => card.getAttribute('data-card-id') ?? ''));
	return [...new Set(ids)];
}

/** Number of messages of a chat stored on this device. */
async function storedMessages(page: Page, chatId: string): Promise<number> {
	return page.evaluate((id) => new Promise<number>((resolve, reject) => {
		const open = indexedDB.open('chats_db');
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const messages = db.objectStoreNames.contains('saved_messages_v34') ? 'saved_messages_v34' : 'messages';
			const request = db.transaction(messages, 'readonly').objectStore(messages).getAll();
			request.onerror = () => { db.close(); reject(request.error); };
			request.onsuccess = () => { db.close(); resolve(request.result.filter((message) => message.chat_id === id).length); };
		};
	}), chatId);
}

async function picture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await page.evaluate(() => document.fonts.ready);
	await testInfo.attach(name, { body: await page.screenshot(), contentType: 'image/png' });
}

/** Another chat can only be named once its encrypted title is stored on this device. */
async function hasStoredTitle(page: Page, chatId: string): Promise<boolean> {
	return page.evaluate((id) => new Promise<boolean>((resolve, reject) => {
		const open = indexedDB.open('chats_db');
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const request = db.transaction('chats', 'readonly').objectStore('chats').get(id);
			request.onerror = () => { db.close(); reject(request.error); };
			request.onsuccess = () => { db.close(); resolve(Boolean(request.result?.encrypted_title)); };
		};
	}), chatId);
}

// One account has one consent, stored on the server: a second try would start already answered
// and with the conversation on another device, so only the first try says anything.
test.describe.configure({ retries: 0 });

// contract-test: direct surface=gui.web assertions=chat-awareness.consent.no-implicit-discovery,conversation-routing.cards.chosen-on-device
test('the conversation names other chats only after a yes on this device, and a no anywhere ends it', async ({ page, browser }: { page: Page; browser: Browser }, testInfo: TestInfo) => {
	test.setTimeout(480_000);
	test.skip(!orchestratorOnForEveryone(), 'The consent is switched off in this source; run a source that has it on.');
	await page.setViewportSize({ width: 390, height: 844 });
	const frames = captureFrames(page);
	await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
	await loginToTestAccount(page);
	await sendMessage(page, withMockMarker(QUESTION, 'chat_flow_capital', 'fast'));
	await expect(page).toHaveURL(/chat-id=[a-zA-Z0-9-]+/, { timeout: 20_000 });
	const otherChat = page.url().match(/chat-id=([^&# ]+)/)?.[1] ?? '';
	await expect.poll(() => hasStoredTitle(page, otherChat), { timeout: 60_000 }).toBe(true);

	// Not asked yet: the first turn of the conversation knows no other chat.
	await openTimeline(page);
	await say(page, 1);
	expect(frames.questions, 'no chat is named before a yes').toEqual([]);
	const question = page.getByTestId('tl-conversation-consent');
	await expect(question).toContainText('May I know which chats you have, and write in them when you ask me to?');
	await expect(page.getByTestId('tl-consent-yes')).toBeEnabled();
	await picture(page, testInfo, '01-question');

	await page.getByTestId('tl-consent-yes').click();
	await expect(question).toHaveCount(0);
	const granted = frames.consents.at(-1)!;
	expect(granted.state).toBe('granted');
	const conversation = granted.orchestrator_chat_id;
	expect(conversation).toBeTruthy();
	expect(conversation).not.toBe(otherChat);
	await picture(page, testInfo, '02-agreed');

	// Read back from the server after a reload, and not asked again.
	const answersBefore = frames.consents.length;
	await openTimeline(page);
	await expect.poll(() => frames.consents.length, { timeout: 30_000 }).toBeGreaterThan(answersBefore);
	expect(frames.consents.at(-1)).toMatchObject({ state: 'granted', orchestrator_chat_id: conversation });
	await expect.poll(() => shownChats(page), { timeout: 60_000 }).toContain(otherChat);
	const before = await shownChats(page);
	const inOtherChat = await storedMessages(page, otherChat);
	expect(inOtherChat).toBeGreaterThan(0);
	await send(page, 1, ABOUT_MY_CHATS);
	// This stack has no decision model: the sentence gets a chat of its own, never a guessed one.
	const started = async () => (await shownChats(page)).filter((id) => !before.includes(id) && id !== conversation);
	await expect.poll(async () => (await started()).length, { timeout: 60_000 }).toBe(1);
	const [ownChat] = await started();
	await expect.poll(() => storedMessages(page, ownChat), { timeout: 60_000 }).toBe(2);
	expect(await storedMessages(page, otherChat), 'nothing is written into another chat on a guess').toBe(inOtherChat);
	await expect(page.getByTestId('tl-conversation-user')).toHaveCount(1);
	await expect(question).toHaveCount(0);
	expect(frames.questions.length, 'the question names the fitting chats').toBeGreaterThan(0);
	for (const { chat_id: asked, route } of frames.questions) {
		expect(asked).toBe(conversation);
		expect(route.cards.length).toBeGreaterThan(0);
		expect(route.cards.length).toBeLessThanOrEqual(8);
		expect(JSON.stringify(route), 'no chat id leaves the device').not.toContain(otherChat);
		for (const card of route.cards) {
			expect(Object.keys(card).filter((field) => !ALLOWED_FIELDS.includes(field)), 'only the allowed fields').toEqual([]);
			expect(card.title.length).toBeGreaterThan(0);
			expect(card.line, 'titles only').toBe('');
		}
	}
	await closeConversation(page);
	await picture(page, testInfo, '03-a-chat-of-its-own');

	// A second browser: same conversation, its own question, and its No ends it for both.
	const context = await createIsolatedBrowserContext(browser, SECOND_BROWSER, { viewport: { width: 1280, height: 800 } });
	try {
		const second = await context.newPage();
		const secondFrames = captureFrames(second);
		await second.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
		await loginToTestAccount(second);
		await openTimeline(second);
		await openConversation(second);
		await expect(second.getByTestId('tl-conversation-user')).toHaveCount(1, { timeout: 60_000 });
		await expect(second.getByTestId('tl-conversation-consent')).toBeVisible();
		expect(secondFrames.questions).toEqual([]);
		await picture(second, testInfo, '04-second-browser-asks-itself');
		await second.getByTestId('tl-consent-no').click();
		await expect(second.getByTestId('tl-conversation-consent')).toHaveCount(0);
		await expect.poll(() => frames.consents.at(-1)?.state, { timeout: 30_000 }).toBe('declined');
	} finally {
		await context.close();
	}

	const named = frames.questions.length;
	await say(page, 2);
	expect(frames.questions.length, 'no chat is named after the no').toBe(named);
	expect(frames.records, 'the message itself never carries chat records').toBe(0);
	await picture(page, testInfo, '05-after-the-no');
	await testInfo.attach('consent-shape', {
		body: JSON.stringify({
			consents: frames.consents.map(({ state }) => state),
			questions: frames.questions.map(({ route }) => ({ cards: route.cards.length, fields: [...new Set(route.cards.flatMap(Object.keys))].sort() }))
		}),
		contentType: 'application/json'
	});
});
