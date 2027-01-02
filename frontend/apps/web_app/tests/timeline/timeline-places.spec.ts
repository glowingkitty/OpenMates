/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=opening a stored search for places, no sound is played or recorded
/**
 * A search for places opens in the page frame, on a phone, an iPad and a laptop, light and dark: a
 * map with a numbered pin for each place, and a line for each with its distance and rating. A tap on
 * the line or its pin opens the place with its map, address, rating and opening hours; Back leads to
 * the list. The chat is stored by a client; no search and no inference runs.
 */
import type { Page, Route, TestInfo } from '@playwright/test';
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
const QUERY = 'Cafés nearby';
const PLACES: [name: string, metres: number, rating: number | null, photo: boolean, lat: number, lon: number][] = [
	['Corner Bakery', 350, 4.7, true, 52.521, 13.401],
	['Morning Bread', 600, 4.6, false, 52.524, 13.41],
	['A very long name of a tea house with a garden, a small stage and a shop for books and cups', 800, 4.4, false, 52.5185, 13.414],
	['Lantern Library Café', 1250, null, false, 52.516, 13.404]
];
const NOTE = 'Excluded 2 places with unknown opening hours.';

function placeChat(): FinishedChat {
	const searchId = randomUUID();
	const places: StoredEmbed[] = PLACES.map(([name, metres, rating, photo, lat, lon], n) => ({
		id: randomUUID(), type: 'place', appId: 'maps', skillId: 'search', parentId: searchId,
		content: {
			type: 'place_result', app_id: 'maps', skill_id: 'search', place_id: `example-${n}`, name, formatted_address: `${n + 1} Example Street, Berlin`,
			location: { latitude: lat, longitude: lon }, types: ['coffee_shop', 'food'], distance_meters: metres, website_uri: 'https://www.cafe.example.org/', phone_number: '+49 30 0000000',
			opening_hours: { weekdayDescriptions: ['Monday: 9:00 – 18:00', 'Tuesday: closed'] },
			...(rating === null ? {} : { rating, user_rating_count: 212 }), ...(photo ? { image_url: 'https://cafe.example.org/photo.jpg' } : {})
		}
	}));
	const fence = '`'.repeat(3);
	return {
		id: randomUUID(), title: 'Cafés', question: 'Which cafés are near me?', icon: 'coffee', category: 'general_knowledge',
		at: Math.floor(Date.now() / 1000) - 600,
		answer: `${fence}json\n${JSON.stringify({ type: 'app_skill_use', embed_id: searchId, app_id: 'maps', skill_id: 'search' })}\n${fence}\n\nThese cafés are near you.`,
		embeds: [
			{
				id: searchId, type: 'app_skill_use', appId: 'maps', skillId: 'search',
				content: { app_id: 'maps', skill_id: 'search', status: 'finished', query: QUERY, provider: 'Example Maps', warnings: [NOTE], result_count: places.length, embed_ids: places.map((p) => p.id) }
			},
			...places
		]
	};
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

// contract-test: tooling
test('a search for places opens with its map, and a place leads back to it', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(420_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.route(/\/api\/v1\/image\?/, (route: Route) =>
		route.fulfill({ path: PHOTO, contentType: 'image/webp', headers: { 'access-control-allow-origin': '*' } })
	);
	// A plain ground in place of the real map.
	const ground = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#e8efe2"/><path d="M0 90L256 130M110 0L140 256" stroke="#fff" stroke-width="12"/></svg>';
	await page.route(/tile\.openstreetmap\.org/, (route: Route) => route.fulfill({ body: ground, contentType: 'image/svg+xml' }));
	await page.setViewportSize(DEVICES[0].size);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	const chat = placeChat();
	await storeFinishedChats(page, [chat]);

	const full = page.getByTestId('tl-embed-full');
	const title = full.getByTestId('tl-page-title');
	const rows = full.getByTestId('tl-row');
	const pins = full.getByTestId('tl-page-map-pin');
	const openSearch = async (): Promise<void> => {
		const line = page.getByTestId('tl-steps-line').first();
		const step = page.getByTestId('tl-step-open').first();
		await expect(line).toBeVisible({ timeout: 90_000 });
		if (!(await step.isVisible())) await line.click();
		await step.click();
		await expect(title).toHaveText(QUERY, { timeout: 30_000 });
		await expect(rows).toHaveCount(PLACES.length, { timeout: 30_000 });
		await expect(pins).toHaveCount(PLACES.length, { timeout: 20_000 });
	};

	for (const { name, size } of DEVICES) {
		await test.step(`the places on ${name}`, async () => {
			await page.setViewportSize(size);
			await page.goto(`/dev/timeline?day=day&theme=light&card=${chat.id}&mode=chat`);
			await openSearch();
			await expect(full.getByTestId('tl-page-source')).toHaveText('4 places, found with Example Maps');
			for (const [n, [words]] of PLACES.entries()) await expect(rows.nth(n)).toContainText(words);
			await expect(rows.nth(0)).toContainText(/350 m[\s\S]*4\.7/);
			await expect(rows.nth(3)).toContainText('1.3 km');
			await expect(full.getByTestId('tl-rows-note')).toHaveText(NOTE);
			expect(await full.getByTestId('tl-page-scroll').evaluate((el: Element) => el.scrollWidth - el.clientWidth), 'pixels cut off at the side').toBeLessThanOrEqual(0);
			const map = await full.getByTestId('tl-page-map').boundingBox();
			for (const pin of await pins.all()) {
				const at = await pin.boundingBox();
				expect(at && map && at.x >= map.x && at.y >= map.y && at.x + at.width <= map.x + map.width && at.y + at.height <= map.y + map.height, 'every pin lies whole on the map').toBe(true);
			}
			await shot(page, testInfo, `places-${name}`);

			await rows.first().click();
			await expect(title).toHaveText('Corner Bakery');
			await expect(full.getByTestId('tl-page-source')).toHaveText('1 Example Street, Berlin');
			await expect(full.getByTestId('tl-page-facts')).toContainText(/4\.7[\s\S]*212 reviews[\s\S]*350 m/);
			await expect(full.getByTestId('tl-place-hours')).toContainText('Monday: 9:00 – 18:00');
			await expect(full.getByTestId('tl-place-website')).toHaveAttribute('href', 'https://www.cafe.example.org/');
			await expect(full.getByTestId('tl-page-go')).toHaveText(/Open in Maps/);
			await expect(full.getByTestId('tl-page-go')).toHaveAttribute('href', /place_id:example-0$/);
			await expect(pins).toHaveCount(1, { timeout: 20_000 });
			await expect(full.getByTestId('tl-place-photo')).toBeVisible();
			await shot(page, testInfo, `place-${name}`);
			const hours = full.getByTestId('tl-place-hours');
			await hours.scrollIntoViewIfNeeded();
			const lefts = await Promise.all([hours.getByRole('listitem').first(), title].map((el) => el.evaluate((one: Element) => one.getBoundingClientRect().left + parseFloat(getComputedStyle(one).paddingLeft))));
			expect(Math.abs(lefts[0] - lefts[1]), 'the hours stand in line with the title').toBeLessThanOrEqual(1);
			await shot(page, testInfo, `place-below-${name}`);
			await full.getByTestId('tl-full-back').click();
			await expect(title, 'one step back leads to the list').toHaveText(QUERY);
			await expect(pins).toHaveCount(PLACES.length, { timeout: 20_000 });
			await pins.nth(1).click();
			await expect(title, 'a tap on a pin opens its place').toHaveText('Morning Bread');
			await page.keyboard.press('Escape');
			await expect(title).toHaveText(QUERY);
			await page.keyboard.press('Escape');
			await expect(full).toHaveCount(0);
		});
	}

	await test.step('dark, the menu, and the chat about a place', async () => {
		await page.setViewportSize(DEVICES[0].size);
		await page.goto(`/dev/timeline?day=day&theme=dark&card=${chat.id}&mode=chat`);
		await openSearch();
		await shot(page, testInfo, 'places-dark');
		await full.getByTestId('tl-full-more').click();
		await expect(full.getByTestId('tl-full-menu').getByTestId('tl-full-action').filter({ hasText: 'Save this search' })).toBeVisible();
		await page.keyboard.press('Escape');
		await rows.first().click();
		await expect(title).toHaveText('Corner Bakery');
		await shot(page, testInfo, 'place-dark');
		await full.getByTestId('tl-page-talk').click();
		await expect(page.getByTestId('tl-page-pin')).toContainText('Corner Bakery');
		await shot(page, testInfo, 'place-talk');
	});
});
