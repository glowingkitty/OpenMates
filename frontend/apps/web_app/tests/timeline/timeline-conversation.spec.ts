/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed words only, no sound is played or recorded
/**
 * The one conversation of the timeline without any call: words typed with no card open, the
 * answer, a picture sent with words, and what an answer started or changed. Real account and
 * stack; answers come from the committed reply fixtures. Pictures are attached for the
 * comparison with docs/design-concepts/timeline-2026-12/screens (talk, sw, tkdark, L_talk).
 */
import type { Page, TestInfo } from '@playwright/test';
import { DEVICES, askCapital, openTimeline, picture } from './helpers/call-conversation';
import { storeFinishedChats, type FinishedChat } from './helpers/store-finished-chats';

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { createProject } = require('../helpers/project-quick-create');
const { naturalProjectName } = require('../helpers/project-names');
const { withMockMarker } = require('../signup-flow-helpers');

const PICTURE = path.resolve(__dirname, '../fixtures/golden_gate_bridge.jpg');
const IPAD = { name: 'ipad', size: { width: 820, height: 1045 } } as const;
const POINTER = 'openmates.timeline.conversation.chat.';

for (const device of DEVICES) {
	// contract-test: tooling
	test(`typed words and a picture go to the conversation, without a call (${device.name})`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
		test.setTimeout(240_000);
		await page.setViewportSize(device.size);
		await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
		await openTimeline(page, 'light');
		const drawer = page.getByTestId('tl-conversation');
		const handle = page.getByTestId('tl-conversation-handle');
		const said = page.getByTestId('tl-conversation-user');
		const answers = page.getByTestId('tl-conversation-answer');

		await handle.click();
		await expect(page.getByTestId('tl-conversation-empty')).toBeVisible();
		await picture(page, testInfo, `empty-${device.name}`);
		// Words typed while it is open belong to it.
		await askCapital(page);
		await expect(answers.last()).toContainText('Berlin', { timeout: 60_000 });
		await expect(said).toHaveCount(1);
		await expect(said.first()).toContainText('capital of Germany');
		expect(
			await said.first().evaluate((bubble: HTMLElement) => bubble.scrollWidth <= bubble.clientWidth),
			'a long word stays inside its bubble'
		).toBe(true);
		await expect(page.getByTestId('tl-conversation-say-again')).toBeVisible();
		await expect(page.getByText(/not built/i), 'nothing unfinished is shown').toHaveCount(0);
		await expect(page.getByTestId('tl-conversation-consent'), 'no question that cannot be answered').toHaveCount(0);
		await picture(page, testInfo, `answer-${device.name}`);

		// The bar stays below the open conversation: a picture goes into it as well.
		await page.getByTestId('tl-type').click();
		await page.getByTestId('tl-field-plus').click();
		await page.getByTestId('tl-plus-photo-input').setInputFiles(PICTURE);
		await expect(page.locator('[data-testid="tl-field"] img')).toBeVisible();
		await page.getByTestId('tl-field').focus();
		await page.keyboard.press('Control+End');
		await page.keyboard.insertText(withMockMarker('What is on this picture?', 'chat_flow_capital', 'fast'));
		await page.getByTestId('tl-send').click();
		await expect(page.getByTestId('tl-field')).toHaveCount(0, { timeout: 60_000 });
		await expect(said, 'the same conversation goes on').toHaveCount(2, { timeout: 60_000 });
		await expect(said.last()).toContainText('What is on this picture?');
		await expect(said.last().locator('img').first(), 'the sent picture is shown').toBeVisible({ timeout: 60_000 });
		await expect(answers).toHaveCount(2, { timeout: 60_000 });
		expect(
			await said.last().evaluate((bubble: HTMLElement) => {
				const edge = bubble.getBoundingClientRect().right;
				return [...bubble.querySelectorAll('img')].every((img) => img.getBoundingClientRect().right <= edge);
			}),
			'the sent picture stays inside its bubble'
		).toBe(true);
		await picture(page, testInfo, `picture-${device.name}`);

		await page.reload({ waitUntil: 'domcontentloaded' });
		await expect(handle.or(drawer).first()).toBeVisible({ timeout: 45_000 });
		if (!(await drawer.isVisible())) await handle.click();
		await expect(said, 'everything is still there after a reload').toHaveCount(2, { timeout: 60_000 });
		await expect(answers).toHaveCount(2);
	});
}

// contract-test: tooling
test('personal data in typed words is replaced before they are sent', async ({ page }: { page: Page }) => {
	test.setTimeout(180_000);
	await page.setViewportSize(DEVICES[0].size);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	await openTimeline(page, 'light');
	const said = page.getByTestId('tl-conversation-user');
	await page.getByTestId('tl-conversation-handle').click();
	// The first words start the conversation, the second ones go on in it.
	for (const [i, address] of ['anna.keller@example.com', 'jonas.brandt@example.com'].entries()) {
		await page.getByTestId('tl-type').click();
		await page.getByTestId('tl-field').click();
		await page.keyboard.insertText(withMockMarker(`Write to ${address} about the capital`, 'chat_flow_capital', 'fast'));
		await page.getByTestId('tl-send').click();
		await expect(page.getByTestId('tl-field')).toHaveCount(0, { timeout: 60_000 });
		await expect(said).toHaveCount(i + 1, { timeout: 60_000 });
		await expect(said.last()).toContainText(/\[EMAIL_\w+\]/);
		await expect(said.last()).not.toContainText(address);
		await expect(page.getByTestId('tl-conversation-answer')).toHaveCount(i + 1, { timeout: 60_000 });
	}
});

// contract-test: tooling
test('words said before the sync has brought the conversation wait for it and go on in it', async ({ page }: { page: Page }) => {
	test.setTimeout(240_000);
	await page.setViewportSize(DEVICES[0].size);
	// While `held` is a list, what the server sends waits in it: a slow sync.
	let held: (() => void)[] | null = null;
	await page.routeWebSocket(/\/ws(?:\?|$)/, (socket) => {
		const server = socket.connectToServer();
		socket.onMessage((message) => server.send(message));
		server.onMessage((message) => (held ? void held.push(() => socket.send(message)) : socket.send(message)));
	});
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	await openTimeline(page, 'light');
	await page.getByTestId('tl-conversation-handle').click();
	await askCapital(page);
	await expect(page.getByTestId('tl-field')).toHaveCount(0, { timeout: 60_000 });
	await expect(page.getByTestId('tl-conversation-answer').last()).toContainText('Berlin', { timeout: 60_000 });
	const pointer = (): Promise<string | null> =>
		page.evaluate((prefix: string) => {
			const key = Object.keys(localStorage).find((name) => name.startsWith(prefix));
			return key ? localStorage.getItem(key) : null;
		}, POINTER);
	const conversationId = await pointer();
	expect(conversationId).toBeTruthy();

	// The device still knows which chat the conversation is, but no longer has any chat.
	held = [];
	await page.evaluate(async () => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const open = indexedDB.open('chats_db');
			open.onsuccess = () => resolve(open.result);
			open.onerror = () => reject(open.error);
		});
		await new Promise<void>((resolve, reject) => {
			const kept = [...db.objectStoreNames].filter((name) => /^(chats|messages|saved_messages_\w+|opened_history\w*|message_window_pages)$/.test(name));
			const change = db.transaction(kept, 'readwrite');
			for (const name of kept) change.objectStore(name).clear();
			change.oncomplete = () => resolve();
			change.onerror = () => reject(change.error);
		});
		db.close();
	});
	await openTimeline(page, 'light');
	await page.getByTestId('tl-conversation-handle').click();
	await page.getByTestId('tl-type').click();
	await page.getByTestId('tl-field').click();
	await page.keyboard.insertText(withMockMarker('And how many people live there?', 'chat_flow_capital', 'fast'));
	await page.getByTestId('tl-send').click();
	// playwright-determinism: allow (proves that nothing happens while the sync is held; there is no state to wait for)
	await page.waitForTimeout(4_000);
	await expect(page.getByTestId('tl-field'), 'the words stay in the field').toContainText('And how many people live there?');

	const waiting: (() => void)[] = held;
	held = null;
	for (const pass of waiting) pass();
	await expect(page.getByTestId('tl-field'), 'sent without another tap').toHaveCount(0, { timeout: 60_000 });
	const said = page.getByTestId('tl-conversation-user');
	await expect(said, 'the same conversation goes on').toHaveCount(2, { timeout: 60_000 });
	await expect(said.last()).toContainText('And how many people live there?');
	await expect(page.getByTestId('tl-conversation-answer')).toHaveCount(2, { timeout: 60_000 });
	expect(await pointer()).toBe(conversationId);
});

// contract-test: tooling
test('an answer shows up to three chats and the change of project', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(540_000);
	await page.setViewportSize(DEVICES[0].size);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	const projectName = naturalProjectName('Kitchen renovation');
	const projectId = await createProject(page, projectName);

	const now = Math.floor(Date.now() / 1000);
	const chat = (title: string, question: string, answer: string, at: number, events: Record<string, unknown>[] = []): FinishedChat => ({
		id: randomUUID(), title, icon: 'hammer', category: 'general_knowledge', question, answer, at, embeds: [], events
	});
	const touched = [
		chat('Tile prices compared', 'Compare tile prices', 'The matt tiles are the cheapest.', now - 900),
		chat('Email to the electrician', 'Write to the electrician', 'The email is ready.', now - 800),
		chat('Worktop measurements', 'Note the measurements', 'The worktop is 2.40 m long.', now - 700),
		chat('Paint colours', 'Suggest paint colours', 'A warm white fits.', now - 600)
	];
	const conversation = chat('Kitchen plans', 'How is the kitchen going?', 'Three things moved on today.', now - 300, [
		{
			type: 'orchestrator_answer_cards',
			message_id: '$answer',
			cards: touched.map(({ id }, i) => ({ chat_id: id, relation: ['started', 'changed', 'talked_about', 'changed'][i] }))
		},
		{ type: 'orchestrator_project_switch', project_id: projectId }
	]);
	await storeFinishedChats(page, [...touched, conversation]);

	// The server part that names the conversation is not live yet. The app notes the chat on this
	// device when the first words are sent; here that note is pointed at the stored chat.
	await openTimeline(page, 'light');
	await page.getByTestId('tl-conversation-handle').click();
	await askCapital(page);
	const note = (): Promise<string | undefined> =>
		page.evaluate((prefix: string) => Object.keys(localStorage).find((key) => key.startsWith(prefix)), POINTER);
	await expect.poll(note, { timeout: 30_000 }).toBeTruthy();
	await page.evaluate(([key, id]: string[]) => localStorage.setItem(key, id), [(await note()) ?? '', conversation.id]);

	for (const device of [...DEVICES, IPAD]) {
		for (const theme of ['light', 'dark'] as const) {
			await page.setViewportSize(device.size);
			await openTimeline(page, theme);
			await page.getByTestId('tl-conversation-handle').click();
			const cards = page.getByTestId('tl-conversation-card');
			await expect(cards, 'four chats were touched, three are shown').toHaveCount(3, { timeout: 60_000 });
			await expect(cards.nth(0)).toContainText('Tile prices compared');
			await expect(cards.nth(1)).toContainText('Email to the electrician');
			await expect(cards.nth(1)).toContainText('Changed');
			await expect(cards.nth(2)).toContainText('Talked about');
			await expect(page.getByTestId('tl-conversation-switch')).toHaveText(`Switched to ${projectName}`);
			await picture(page, testInfo, `cards-${device.name}-${theme}`);
			// playwright-determinism: allow (the strip belongs to the whole app and has no test id)
			const edge = await page.locator('.safari-browser-tint-sampler.bottom').evaluate((strip) => getComputedStyle(strip).backgroundColor);
			expect(edge, 'the strip for Safari does not cut into the open conversation').toBe('rgba(0, 0, 0, 0)');
			await page.getByTestId('tl-type').click();
			await expect(page.getByTestId('tl-field'), 'typing goes on below the open conversation').toBeVisible();
			await expect(page.getByTestId('tl-conversation')).toBeVisible();
			await picture(page, testInfo, `typing-${device.name}-${theme}`);
		}
	}

	await openTimeline(page, 'light');
	await page.getByTestId('tl-conversation-handle').click();
	await page.getByTestId('tl-conversation-card').first().click();
	await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', touched[0].id);
	await expect(page.getByTestId('tl-conversation')).toHaveCount(0);
	await picture(page, testInfo, 'opened-from-conversation');
	await page.getByTestId('tl-back').click();
	await page.getByTestId('tl-conversation-handle').click();
	await page.getByTestId('tl-conversation-switch').click();
	await expect(page.getByTestId('tl-conversation')).toHaveCount(0);
	await expect(page.getByTestId('tl-projects-strip').locator('[aria-pressed="true"]')).toContainText(projectName);
	await picture(page, testInfo, 'switched-project');
});
