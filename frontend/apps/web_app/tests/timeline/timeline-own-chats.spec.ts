/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed words only, no sound is played or recorded
/**
 * Every question asked on the timeline gets a chat and a card of its own, also on an account that
 * already has a conversation, after a reload, and when one is sent right behind another.
 */
import type { Page, TestInfo } from '@playwright/test';
import { DEVICES, askCapital, glideOver, openTimeline, picture } from './helpers/call-conversation';

const { test, expect } = require('../helpers/cookie-audit');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { withMockMarker } = require('../signup-flow-helpers');

const QUESTIONS = ['Which herbs grow on a balcony?', 'How do bees find their way home?', 'Why is the sea salty?'];

for (const device of [...DEVICES, { name: 'ipad', size: { width: 820, height: 1180 } }]) {
	// contract-test: tooling
	test(`three questions on the timeline are three chats with a card each (${device.name})`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
		test.setTimeout(420_000);
		await page.setViewportSize(device.size);
		await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
		await openTimeline(page, 'light');
		const drawer = page.getByTestId('tl-conversation');
		const handle = page.getByTestId('tl-conversation-handle');
		const said = page.getByTestId('tl-conversation-user');
		const field = page.getByTestId('tl-field');
		const ids = async (): Promise<string[]> => [
			...new Set<string>(await page.getByTestId('tl-card').evaluateAll((cards: Element[]) => cards.map((card) => card.getAttribute('data-card-id') ?? '')))
		];
		const ask = async (words: string): Promise<void> => {
			if (!(await field.isVisible())) await page.getByTestId('tl-type').click();
			await expect(field).toBeFocused();
			await page.keyboard.insertText(withMockMarker(words, 'chat_flow_capital', 'fast'));
			await page.getByTestId('tl-send').click();
			await expect(field, 'the words have left').toHaveCount(0, { timeout: 90_000 });
		};

		// Words typed in the opened conversation belong to it.
		await handle.click();
		await askCapital(page);
		await expect(page.getByTestId('tl-conversation-answer').last()).toContainText('Berlin', { timeout: 60_000 });
		await page.getByTestId('tl-conversation-grab').click();
		await expect(drawer).toHaveCount(0);
		await glideOver(page);
		const conversationId = await page.evaluate(() => {
			const key = Object.keys(localStorage).find((name) => name.startsWith('openmates.timeline.conversation.chat.'));
			return key ? localStorage.getItem(key) : null;
		});
		expect(conversationId, 'the first words in it have started the conversation').toBeTruthy();
		await expect.poll(async () => (await ids()).includes(conversationId ?? ''), { timeout: 30_000, message: 'its own card is there' }).toBe(true);
		const before = await ids();
		const started = async (): Promise<string[]> => (await ids()).filter((id) => !before.includes(id));

		await ask(QUESTIONS[0]);
		await expect.poll(async () => (await started()).length, { timeout: 30_000 }).toBe(1);
		await openTimeline(page, 'light');
		// The second is not answered yet when the third is sent.
		await ask(QUESTIONS[1]);
		await ask(QUESTIONS[2]);
		await expect.poll(async () => (await started()).length, { timeout: 30_000, message: 'a card for each question' }).toBe(3);
		await expect(page.locator('[data-testid="tl-card"][data-state="running"]')).toHaveCount(0, { timeout: 90_000 });
		await picture(page, testInfo, `three-cards-${device.name}`);

		await openTimeline(page, 'light');
		await expect.poll(async () => (await started()).length, { timeout: 45_000, message: 'still three after a reload' }).toBe(3);
		const asked: string[] = [];
		for (const id of await started()) {
			const card = page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`).first();
			await card.scrollIntoViewIfNeeded();
			await glideOver(page);
			await card.click();
			await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', id);
			const messages = page.getByTestId('tl-msg-user');
			await expect(messages, 'one question in each chat').toHaveCount(1, { timeout: 60_000 });
			// The opened chat stays hidden until every message has its final place; hidden words read as empty.
			await expect(messages.first(), 'the question is seen').toBeVisible({ timeout: 30_000 });
			asked.push((await messages.first().innerText()).split('?')[0].trim() + '?');
			await page.getByTestId('tl-back').click();
			await expect(page.getByTestId('tl-card-screen')).toHaveCount(0);
		}
		expect(asked.sort(), 'each question in a chat of its own').toEqual([...QUESTIONS].sort());

		await handle.click();
		await expect(said, 'the conversation has only what was typed in it').toHaveCount(1, { timeout: 60_000 });
		await expect(said.first()).toContainText('capital of Germany');

		// Opened over a card, the conversation is what the person has in front of them: the words are for it.
		await page.getByTestId('tl-conversation-grab').click();
		await expect(drawer).toHaveCount(0);
		await glideOver(page);
		const cardId = (await started())[0];
		await page.locator(`[data-testid="tl-card"][data-card-id="${cardId}"]`).first().click();
		await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', cardId);
		await expect(page.getByTestId('tl-msg-user').first()).toBeVisible({ timeout: 60_000 });
		await glideOver(page);
		await handle.click();
		await expect(drawer).toBeVisible();
		await askCapital(page);
		await expect(said, 'the words are in the conversation').toHaveCount(2, { timeout: 60_000 });
		await picture(page, testInfo, `conversation-over-card-${device.name}`);
		if (await page.getByTestId('tl-field').isVisible()) await page.keyboard.press('Escape');
		await page.getByTestId('tl-conversation-grab').click();
		await expect(drawer).toHaveCount(0);
		await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', cardId);
		await expect(page.getByTestId('tl-msg-user'), 'the card below has only its own question').toHaveCount(1);
	});
}
