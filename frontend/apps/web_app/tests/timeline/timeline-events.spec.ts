/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=opening a stored search for events, no sound is played or recorded
/**
 * A search for events opens in the page frame, on a phone, an iPad and a laptop, light and dark: a
 * line for each event with its day, time and price. A tap opens the event with its picture, when
 * and where it is, what it costs, its text and the map, and Back leads to the list at the place
 * where it was left. The chat is stored by a client; no search and no inference runs.
 */
import type { Locator, Page, Route, TestInfo } from '@playwright/test';
import { settled } from './helpers/settled';
import { storeFinishedChats, type FinishedChat, type StoredEmbed } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');

const { email, password, otpKey } = getTestAccount();
const DEVICES = [
	{ name: 'phone', size: { width: 390, height: 844 } },
	{ name: 'ipad', size: { width: 820, height: 1180 } },
	{ name: 'laptop', size: { width: 1280, height: 800 } }
] as const;
const PHOTO = path.resolve(__dirname, '../../static/store-examples/travel-stays-2.webp');
const QUERY = 'Concerts this week';
const DAY = 86_400_000;
/** In the future, in UTC, so that day and time are the same wherever the test runs. */
const startOf = (n: number): Date => new Date(Math.floor(Date.now() / DAY) * DAY + (3 + n) * DAY + 20 * 3_600_000);
const EVENTS: [title: string, price: number | null][] = [
	['Strings by candlelight', 18],
	['Open jam session', null],
	['Organ at noon', null],
	['A very long name of an evening with songs, stories, pictures and a walk through the old town', 9.5],
	['Songs for the winter', 12],
	['Choir in the station', null],
	['Piano in the dark', 25]
];

function eventChat(): FinishedChat {
	const searchId = randomUUID();
	const events: StoredEmbed[] = EVENTS.map(([title, price], n) => ({
		id: randomUUID(), type: 'event', appId: 'events', skillId: 'search', parentId: searchId,
		content: {
			type: 'event_result', app_id: 'events', skill_id: 'search', title, provider: 'Example Events', url: `https://events.example.org/${n}`, timezone: 'UTC', event_type: 'PHYSICAL',
			date_start: startOf(n % 6).toISOString(), date_end: new Date(startOf(n % 6).getTime() + 7_200_000).toISOString(),
			description: '<p>Vivaldi and film music with <strong>200 candles</strong>.</p><p>Doors open at 19:15.</p>',
			venue_name: 'Old Mill Hall', venue_address: 'Mill Street 1', venue_city: 'Berlin', venue_country: 'Germany', venue_lat: 52.52, venue_lon: 13.405,
			organizer_name: 'Candle Concerts', rsvp_count: 120, image_url: 'https://events.example.org/photo.jpg',
			...(price === null ? { is_paid: false } : { is_paid: true, fee_amount: price, fee_currency: 'EUR' })
		}
	}));
	const fence = '`'.repeat(3);
	return {
		id: randomUUID(), title: 'Concerts', question: 'Which concerts are there this week?', icon: 'music', category: 'general_knowledge',
		at: Math.floor(Date.now() / 1000) - 600,
		answer: `${fence}json\n${JSON.stringify({ type: 'app_skill_use', embed_id: searchId, app_id: 'events', skill_id: 'search' })}\n${fence}\n\nThese concerts are this week.`,
		embeds: [
			{
				id: searchId, type: 'app_skill_use', appId: 'events', skillId: 'search',
				content: { app_id: 'events', skill_id: 'search', status: 'finished', query: QUERY, provider: 'Example Events', result_count: events.length, embed_ids: events.map((e) => e.id) }
			},
			...events
		]
	};
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

const scrolled = (full: Locator): Promise<number> => full.getByTestId('tl-page-scroll').evaluate((el: Element) => el.scrollTop);

// contract-test: tooling
test('a search for events opens in the page frame, and an event leads back to it', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(420_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.route(/\/api\/v1\/image\?/, (route: Route) =>
		route.fulfill({ path: PHOTO, contentType: 'image/webp', headers: { 'access-control-allow-origin': '*' } })
	);
	// The parts of a map come without permission to read them, as from the real map.
	await page.route(/tile\.openstreetmap\.org/, (route: Route) => route.fulfill({ path: PHOTO, contentType: 'image/webp' }));
	await page.setViewportSize(DEVICES[0].size);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	const chat = eventChat();
	await storeFinishedChats(page, [chat]);

	const full = page.getByTestId('tl-embed-full');
	const title = full.getByTestId('tl-page-title');
	const rows = full.getByTestId('tl-row');
	const openSearch = async (): Promise<void> => {
		const line = page.getByTestId('tl-steps-line').first();
		const step = page.getByTestId('tl-step-open').first();
		await expect(line).toBeVisible({ timeout: 90_000 });
		if (!(await step.isVisible())) await line.click();
		await step.click();
		await expect(title).toHaveText(QUERY, { timeout: 30_000 });
		await expect(rows).toHaveCount(EVENTS.length, { timeout: 30_000 });
	};

	for (const { name, size } of DEVICES) {
		await test.step(`the events on ${name}`, async () => {
			await page.setViewportSize(size);
			await page.goto(`/dev/timeline?day=day&theme=light&card=${chat.id}&mode=chat`);
			await openSearch();
			await expect(full.getByTestId('tl-page-source')).toHaveText('7 events in Berlin');
			for (const [n, [words, price]] of EVENTS.entries()) {
				await expect(rows.nth(n)).toContainText(words);
				await expect(rows.nth(n)).toContainText(price === null ? 'free' : String(price));
				await expect(rows.nth(n)).toContainText(String(startOf(n % 6).getUTCDate()));
			}
			await expect(full.getByTestId('tl-page-picture'), 'a list has no picture on top').toHaveCount(0);
			expect(await full.getByTestId('tl-page-scroll').evaluate((el: Element) => el.scrollWidth - el.clientWidth), 'pixels cut off at the side').toBeLessThanOrEqual(0);
			await shot(page, testInfo, `events-${name}`);

			const last = rows.last();
			await last.scrollIntoViewIfNeeded();
			await settled(page);
			const before = await scrolled(full);
			await last.click();
			await expect(title).toHaveText('Piano in the dark');
			await expect(full.getByTestId('tl-page-facts')).toContainText('Old Mill Hall');
			await expect(full.getByTestId('tl-page-facts')).toContainText('25');
			await expect(full.getByTestId('tl-page-go')).toHaveAttribute('href', 'https://events.example.org/6');
			await expect(full.getByTestId('tl-page-go')).toHaveText(/Get tickets/);
			await expect(full.getByTestId('tl-event-text').locator('strong')).toHaveText('200 candles');
			await expect(full.getByTestId('tl-event-people')).toHaveText('Organised by Candle Concerts, 120 going');
			await expect(full.getByTestId('tl-full-view'), 'nothing of the view behind shows through').toHaveCSS('opacity', '0');
			await expect(full.getByTestId('tl-event-address')).toHaveText('Mill Street 1, Berlin, Germany');
			await shot(page, testInfo, `event-${name}`);
			const map = full.getByTestId('tl-event-map');
			await map.scrollIntoViewIfNeeded();
			await expect(map.getByTestId('tl-page-map-pin')).toBeVisible({ timeout: 20_000 });
			await shot(page, testInfo, `event-map-${name}`);
			await full.getByTestId('tl-full-back').click();
			await expect(title, 'one step back leads to the list').toHaveText(QUERY);
			await expect(rows).toHaveCount(EVENTS.length);
			expect(Math.abs((await scrolled(full)) - before), 'pixels the list moved meanwhile').toBeLessThanOrEqual(1);
			await page.keyboard.press('Escape');
			await expect(full).toHaveCount(0);
		});
	}

	await test.step('the heart of the current view stands in the menu as Save', async () => {
		await page.setViewportSize(DEVICES[0].size);
		await page.goto(`/dev/timeline?day=day&theme=light&card=${chat.id}&mode=chat`);
		await openSearch();
		await rows.first().click();
		await expect(title).toHaveText(EVENTS[0][0]);
		const action = full.getByTestId('tl-full-menu').getByTestId('tl-full-action');
		await full.getByTestId('tl-full-more').click();
		await expect(action.filter({ hasText: /^Save$/ })).toBeVisible();
		await shot(page, testInfo, 'event-menu');
	});

	await test.step('dark, and a mark on the map goes along', async () => {
		await page.setViewportSize(DEVICES[0].size);
		await page.goto(`/dev/timeline?day=day&theme=dark&card=${chat.id}&mode=chat`);
		await openSearch();
		await shot(page, testInfo, 'events-dark');
		await rows.first().click();
		await expect(title).toHaveText(EVENTS[0][0]);
		await shot(page, testInfo, 'event-dark');
		const map = full.getByTestId('tl-event-map');
		await map.scrollIntoViewIfNeeded();
		await settled(page);
		await full.getByTestId('tl-page-pen').click();
		await full.getByTestId(/^tl-page-pen-(?!done)/).first().click();
		const box = await map.boundingBox();
		if (!box) throw new Error('the map has no place on the page');
		await page.mouse.move(box.x + 60, box.y + 40);
		await page.mouse.down();
		await page.mouse.move(box.x + 180, box.y + 90, { steps: 6 });
		await page.mouse.up();
		await expect(full.getByTestId('tl-page-line')).toHaveCount(1);
		await shot(page, testInfo, 'event-marked');
		await full.getByTestId('tl-page-pen-done').click();
		await full.getByTestId('tl-page-talk').click();
		await expect(page.getByTestId('tl-page-pin')).toContainText(EVENTS[0][0]);
		await expect(page.getByText('Your marks could not be added to the message')).toHaveCount(0);
		await shot(page, testInfo, 'event-talk');
	});
});
