/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=opening a stored search for connections, no sound is played or recorded
/**
 * A search for connections opens in the page frame, on a phone, an iPad and a laptop, light and
 * dark: from where to where, how many on which day, and a line for each with its times, duration,
 * changes and price. A tap opens that connection with the map, its rides and the change at night, and
 * Back leads to the list at the place where it was left. The booking link is asked for only when the
 * person presses the button; the answer to that is made by the test. The chat is stored by a client; no search and no inference runs.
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
const TILE = path.resolve(__dirname, '../../static/store-examples/travel-stays-2.webp');
const BERLIN = { lat: 52.525, lon: 13.369 };
const HAMBURG = { lat: 53.553, lon: 10.006 };
const HANNOVER = { lat: 52.377, lon: 9.741 };
const TITLE = 'Berlin Hbf to Hamburg Hbf';
/** The connections of the drawing: leaves, arrives, duration, price, changes. */
const WAYS: [leaves: string, arrives: string, duration: string, price: string, stops: number][] = [
	['07:38', '09:22', '1h 44m', '39.90', 0],
	['08:36', '10:25', '1h 49m', '27.90', 0],
	['09:06', '11:54', '2h 48m', '19.90', 1],
	['10:36', '12:25', '1h 49m', '44.90', 0],
	['11:38', '13:22', '1h 44m', '49.90', 0],
	['12:06', '14:54', '2h 48m', '24.90', 1],
	['15:06', '17:54', '2h 48m', '22.90', 1],
	['22:58', '05:46', '6h 48m', '21.90', 1]
];
const byDay = (clock: string): boolean => clock > '08:17' && clock < '15:57';

function trainChat(): FinishedChat {
	const searchId = randomUUID();
	const ways: StoredEmbed[] = WAYS.map(([leaves, arrives, duration, price, stops]) => {
		const departure = `2026-12-26T${leaves}:00+01:00`;
		const arrival = `2026-12-${arrives < leaves ? 27 : 26}T${arrives}:00+01:00`;
		const ride = (from: string, leaving: string, a: typeof BERLIN, to: string, arriving: string, b: typeof BERLIN, lasts: string) => ({
			carrier: 'Example Rail', number: 'ER 100', mode: 'train', duration: lasts,
			departure_station: from, departure_time: leaving, departure_is_daytime: byDay(leaving.slice(11, 16)), departure_latitude: a.lat, departure_longitude: a.lon,
			arrival_station: to, arrival_time: arriving, arrival_is_daytime: byDay(arriving.slice(11, 16)), arrival_latitude: b.lat, arrival_longitude: b.lon
		});
		const night = leaves === '22:58';
		const segments = night
			? [
					ride('Berlin Hbf', departure, BERLIN, 'Hannover Hbf', '2026-12-27T00:38:00+01:00', HANNOVER, '1h 40m'),
					ride('Hannover Hbf', '2026-12-27T04:28:00+01:00', HANNOVER, 'Hamburg Hbf', arrival, HAMBURG, '1h 18m')
				]
			: [ride('Berlin Hbf', departure, BERLIN, 'Hamburg Hbf', arrival, HAMBURG, duration)];
		const layovers = night ? [{ airport: 'Hannover Hbf', duration: '3h 50m', duration_minutes: 230, overnight: true }] : [];
		return {
			id: randomUUID(), type: 'connection', appId: 'travel', skillId: 'search_connections', parentId: searchId,
			content: {
				type: 'connection', app_id: 'travel', skill_id: 'search_connections', transport_method: 'train', trip_type: 'one_way', total_price: price, currency: 'EUR',
				origin: 'Berlin Hbf', destination: 'Hamburg Hbf', departure, arrival, duration, stops,
				legs: [{ leg_index: 0, origin: 'Berlin Hbf', destination: 'Hamburg Hbf', departure, arrival, duration, stops, segments, layovers }],
				...(night ? { booking_token: randomUUID() } : { booking_url: 'https://tickets.example.org/one', booking_provider: 'Example Rail' })
			}
		};
	});
	const fence = '`'.repeat(3);
	return {
		id: randomUUID(), title: 'Trains to Hamburg', question: 'Which trains go to Hamburg on 26 December?', icon: 'train', category: 'general_knowledge',
		at: Math.floor(Date.now() / 1000) - 600,
		answer: `${fence}json\n${JSON.stringify({ type: 'app_skill_use', embed_id: searchId, app_id: 'travel', skill_id: 'search_connections' })}\n${fence}\n\nThese trains go to Hamburg.`,
		embeds: [
			{
				id: searchId, type: 'app_skill_use', appId: 'travel', skillId: 'search_connections',
				content: { app_id: 'travel', skill_id: 'search_connections', status: 'finished', query: 'Berlin to Hamburg', provider: 'Example Rail', result_count: ways.length, embed_ids: ways.map((w) => w.id) }
			},
			...ways
		]
	};
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

const scrolled = (full: Locator): Promise<number> => full.getByTestId('tl-page-scroll').evaluate((el: Element) => el.scrollTop);

// contract-test: tooling
test('a search for connections opens in the page frame, and a connection leads back to it', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(420_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.route(/tile\.openstreetmap\.org/, (route: Route) => route.fulfill({ path: TILE, contentType: 'image/webp' }));
	await page.route(/\/v1\/apps\/travel\/booking-link/, (route: Route) =>
		route.fulfill({ json: { success: true, booking_url: 'https://tickets.example.org/night', booking_provider: 'Example Rail' } })
	);
	await page.setViewportSize(DEVICES[0].size);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	const chat = trainChat();
	await storeFinishedChats(page, [chat]);

	const full = page.getByTestId('tl-embed-full');
	const title = full.getByTestId('tl-page-title');
	const lines = full.getByTestId('tl-connection');
	const openSearch = async (): Promise<void> => {
		const line = page.getByTestId('tl-steps-line').first();
		const step = page.getByTestId('tl-step-open').first();
		await expect(line).toBeVisible({ timeout: 90_000 });
		if (!(await step.isVisible())) await line.click();
		await step.click();
		await expect(title).toHaveText(TITLE, { timeout: 30_000 });
		await expect(lines).toHaveCount(WAYS.length, { timeout: 30_000 });
	};

	for (const { name, size } of DEVICES) {
		await test.step(`the connections on ${name}`, async () => {
			await page.setViewportSize(size);
			await page.goto(`/dev/timeline?day=day&theme=light&card=${chat.id}&mode=chat`);
			await openSearch();
			await expect(full.getByTestId('tl-page-source')).toHaveText(/^8 connections on \S+ \S+ \S+$/);
			for (const [n, [leaves, arrives, , price, stops]] of WAYS.entries()) {
				await expect(lines.nth(n)).toContainText(leaves.replace(/^0/, ''));
				await expect(lines.nth(n)).toContainText(arrives.replace(/^0/, ''));
				await expect(lines.nth(n)).toContainText(price);
				await expect(lines.nth(n)).toContainText(stops ? '1 change' : 'direct');
			}
			await expect(lines.getByText('Overnight'), 'only the night train').toHaveCount(1);
			await expect(full.getByTestId('tl-page-picture'), 'a list has no picture on top').toHaveCount(0);
			await expect(full.getByTestId('tl-page-talk')).toBeInViewport({ ratio: 1 });
			expect(await full.getByTestId('tl-page-scroll').evaluate((el: Element) => el.scrollWidth - el.clientWidth), 'pixels cut off at the side').toBeLessThanOrEqual(0);
			await shot(page, testInfo, `connections-${name}`);

			const last = lines.last();
			await last.scrollIntoViewIfNeeded();
			await settled(page);
			const before = await scrolled(full);
			await shot(page, testInfo, `connections-end-${name}`);
			await last.click();
			await expect(lines, 'the connection itself').toHaveCount(0);
			await expect(title).toHaveText('22:58 to 5:46', { timeout: 30_000 });
			await expect(full.getByTestId('tl-page-source')).toHaveText(/^\S+ to \S+ \S+ \S+$/);
			await expect(full.getByTestId('tl-page-facts')).toContainText('6 h 48');
			await expect(full.getByTestId('tl-page-facts')).toContainText('21.90');
			await expect(full.getByTestId('tl-page-map-pin')).toBeVisible({ timeout: 20_000 });
			await expect(full.getByTestId('tl-page-map-line')).toHaveCount(2);
			await shot(page, testInfo, `connection-${name}`);
			await expect(full.getByTestId('tl-trip-stop')).toHaveText([/22:58\s*Berlin Hbf/, /0:38\s*Hannover Hbf/, /4:28\s*Hannover Hbf/, /5:46\s*Hamburg Hbf/]);
			await expect(full.getByTestId('tl-trip-change')).toHaveText(/3 h 50\s*overnight in Hannover Hbf/);
			await full.getByTestId('tl-trip-stop').last().scrollIntoViewIfNeeded();
			expect(await full.getByTestId('tl-page-scroll').evaluate((el: Element) => el.scrollWidth - el.clientWidth), 'pixels cut off at the side').toBeLessThanOrEqual(0);
			await shot(page, testInfo, `connection-below-${name}`);
			await full.getByTestId('tl-full-back').click();
			await expect(title, 'one step back leads to the list').toHaveText(TITLE);
			await expect(lines).toHaveCount(WAYS.length);
			expect(Math.abs((await scrolled(full)) - before), 'pixels the list moved meanwhile').toBeLessThanOrEqual(1);
			await page.keyboard.press('Escape');
			await expect(full).toHaveCount(0);
			await expect(page.getByTestId('tl-chat'), 'the next step back leads to the chat').toBeVisible();
		});
	}

	await test.step('the link to book is asked for with the main button, the rest stands in the menu', async () => {
		await page.setViewportSize(DEVICES[0].size);
		await page.goto(`/dev/timeline?day=day&theme=dark&card=${chat.id}&mode=chat`);
		await openSearch();
		const go = full.getByTestId('tl-page-go');
		await lines.first().click();
		await expect(title).toHaveText('7:38 to 9:22');
		await expect(go).toHaveText(/Book on Example Rail/);
		await expect(go).toHaveAttribute('href', 'https://tickets.example.org/one');
		await shot(page, testInfo, 'connection-dark');
		await full.getByTestId('tl-full-back').click();
		await lines.last().click();
		await expect(go).toHaveText('Get booking link');
		await go.click();
		await expect(go).toHaveText('Book on Example Rail', { timeout: 15_000 });
		await full.getByTestId('tl-full-more').click();
		const action = full.getByTestId('tl-full-menu').getByTestId('tl-full-action');
		await expect(action.filter({ hasText: /^Save$/ })).toBeVisible();
		await expect(action.filter({ hasText: /calendar/i })).toBeVisible();
		await shot(page, testInfo, 'connection-menu');
	});

	await test.step('dark, and the chat about the connections', async () => {
		await page.setViewportSize(DEVICES[0].size);
		await page.goto(`/dev/timeline?day=day&theme=dark&card=${chat.id}&mode=chat`);
		await openSearch();
		await shot(page, testInfo, 'connections-dark');
		await full.getByTestId('tl-page-talk').click();
		await expect(page.getByTestId('tl-page-pin')).toContainText(TITLE);
		await shot(page, testInfo, 'connections-talk');
	});
});
