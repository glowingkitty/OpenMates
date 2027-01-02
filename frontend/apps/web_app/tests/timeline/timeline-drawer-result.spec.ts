/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=opening a stored result, no sound is played or recorded
/**
 * A result that is the whole answer opens from the drawer, with and without a card open below
 * (beside words the drawer shows only the words); its "..." opens the app's menu; and every way
 * back goes one step: out of the menu or the result, then out of the drawer, then out of the card.
 * The chats are stored by a client; only the first words use a committed reply fixture.
 */
import type { Page, TestInfo } from '@playwright/test';
import { DEVICES, askCapital, glideOver, openTimeline, picture } from './helpers/call-conversation';
import { storeFinishedChats, type FinishedChat } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');

const IPAD = { name: 'ipad', size: { width: 820, height: 1045 } } as const;
const POINTER = 'openmates.timeline.conversation.chat.';
const TITLE = /Ten places for dinner/;

// contract-test: tooling
test('a result in the conversation opens from the drawer and closes back to it', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(420_000);
	await page.setViewportSize(DEVICES[0].size);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });

	const now = Math.floor(Date.now() / 1000);
	const embedId = randomUUID();
	const fence = '`'.repeat(3);
	const started: FinishedChat = {
		id: randomUUID(), title: 'Table for four', question: 'Book a table', answer: 'The table is booked.',
		icon: 'utensils', category: 'general_knowledge', at: now - 900, embeds: []
	};
	const conversation: FinishedChat = {
		id: randomUUID(), title: 'Dinner plans', question: 'Where can we eat tonight?', icon: 'utensils',
		category: 'general_knowledge', at: now - 300,
		answer: `${fence}json\n${JSON.stringify({ type: 'website', embed_id: embedId })}\n${fence}`,
		embeds: [{
			id: embedId, type: 'website', appId: 'web', skillId: 'search',
			content: {
				url: 'https://example.org/restaurants', title: 'Ten places for dinner by the river',
				description: 'From small wine bars to long tables under the trees.',
				extra_snippets: ['Most kitchens close at ten.', 'Book a table outside at least one day before.']
			}
		}],
		events: [{ type: 'orchestrator_answer_cards', message_id: '$answer', cards: [{ chat_id: started.id, relation: 'started' }] }]
	};
	await storeFinishedChats(page, [started, conversation]);

	// The app notes the conversation's chat on this device with the first words; the note is
	// then pointed at the stored chat, as in timeline-conversation.spec.ts.
	await openTimeline(page, 'light');
	await page.getByTestId('tl-conversation-handle').click();
	await askCapital(page);
	const note = (): Promise<string | undefined> =>
		page.evaluate((prefix: string) => Object.keys(localStorage).find((key) => key.startsWith(prefix)), POINTER);
	await expect.poll(note, { timeout: 30_000 }).toBeTruthy();
	await page.evaluate(([key, id]: string[]) => localStorage.setItem(key, id), [(await note()) ?? '', conversation.id]);

	const drawer = page.getByTestId('tl-conversation');
	const full = page.getByTestId('tl-embed-full');
	const preview = drawer.locator('[data-embed-id], [data-testid="embed-preview"]').first();
	const openResult = async (): Promise<void> => {
		await expect(preview).toBeVisible({ timeout: 60_000 });
		await glideOver(page);
		await preview.click();
		await expect(full, 'exactly one full view opens').toHaveCount(1, { timeout: 30_000 });
		await expect(full.getByTestId('tl-page-title')).toHaveText(TITLE, { timeout: 30_000 });
		// A real click has to reach it: nothing, not even the drawer, lies on top.
		await full.getByTestId('tl-full-title').click({ trial: true });
		// At its lower end as well: the result ends above the bar with the three buttons.
		await glideOver(page);
		await full.getByTestId('tl-page-go').click({ trial: true });
		const bar = page.getByTestId('tl-bar');
		await expect(bar).toBeVisible();
		const seen = (el: HTMLElement): string => getComputedStyle(el).backgroundColor;
		expect(['rgba(0, 0, 0, 0)', await full.evaluate(seen)], 'the bar shows no strip of its own').toContain(await bar.evaluate(seen));
	};

	// playwright-determinism: allow -- the current app's menu has no test id, and it stays as it is.
	const menu = page.locator('.menu-container.show');
	const openMenu = async (): Promise<void> => {
		await glideOver(page);
		await preview.hover();
		await preview.getByTestId('result-preview-more').click();
		await expect(menu).toBeVisible();
	};
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });

	for (const device of [...DEVICES, IPAD]) {
		await test.step(device.name, async () => {
			await page.setViewportSize(device.size);
			await openTimeline(page, 'light');
			await page.getByTestId('tl-conversation-handle').click();
			await openResult();
			await picture(page, testInfo, `result-${device.name}`);
			await full.getByTestId('tl-full-back').click();
			await expect(full).toHaveCount(0);
			await expect(drawer, 'back leads to the conversation').toBeVisible();

			await openResult();
			await page.keyboard.press('Escape');
			await expect(full).toHaveCount(0);
			await expect(drawer, 'the first step back closes only the result').toBeVisible();
			await page.keyboard.press('Escape');
			await expect(drawer, 'the second one closes the conversation').toHaveCount(0);

			await page.getByTestId('tl-conversation-handle').click();
			await page.getByTestId('tl-conversation-card').first().click();
			await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', started.id);
			await glideOver(page);
			await expect(full, 'the card does not open the result by itself').toHaveCount(0);

			// The same with the card open below: the drawer answers, and the card stays for last.
			const card = page.getByTestId('tl-card-screen');
			await page.getByTestId('tl-conversation-handle').click();
			await openResult();
			await picture(page, testInfo, `result-over-card-${device.name}`);
			await page.keyboard.press('Escape');
			await expect(full).toHaveCount(0);
			await expect(drawer).toBeVisible();

			await openMenu();
			await picture(page, testInfo, `result-menu-${device.name}`);
			await page.keyboard.press('Escape');
			await expect(menu, 'the first step back closes only the menu').toHaveCount(0);
			await expect(drawer).toBeVisible();
			await openMenu();
			await menu.getByRole('button', { name: 'Copy', exact: true }).click();
			await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(TITLE);
			await expect(menu).toHaveCount(0);
			await openMenu();
			await menu.getByRole('button', { name: 'View', exact: true }).click();
			await expect(full, 'View opens it once').toHaveCount(1, { timeout: 30_000 });
			await expect(full.getByTestId('tl-page-title')).toHaveText(TITLE, { timeout: 30_000 });
			await full.getByTestId('tl-full-back').click();
			await expect(full).toHaveCount(0);

			await page.keyboard.press('Escape');
			await expect(drawer, 'then the conversation closes').toHaveCount(0);
			await expect(card, 'the card is still open').toHaveAttribute('data-card-id', started.id);
			await glideOver(page);
			await page.keyboard.press('Escape');
			await expect(card, 'and closes last').toHaveCount(0);
		});
	}
});
