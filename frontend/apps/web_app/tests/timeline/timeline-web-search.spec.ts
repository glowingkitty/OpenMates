/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=opening a stored search, no sound is played or recorded
/**
 * A web search opens in the page frame, on a phone, an iPad and a laptop, light and dark: the words
 * searched for, how many pages were found with what, and the pages as tiles, also without a picture
 * and with a long title. A tap opens one page in the same frame, and Back leads to the search at the
 * place where it was left. The chat is stored by a client; no search and no inference runs.
 */
import type { Locator, Page, Request, Response, Route, TestInfo } from '@playwright/test';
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
	{ name: 'phone', size: { width: 390, height: 844 }, columns: 2 },
	{ name: 'ipad', size: { width: 820, height: 1180 }, columns: 4 },
	{ name: 'laptop', size: { width: 1280, height: 800 }, columns: 4 }
] as const;
const PHOTO = path.resolve(__dirname, '../../static/store-examples/travel-stays-2.webp');
const QUERY = 'night trains to Paris';
const LAST = 'Which bed to book on a night train';
const PAGES: [title: string, site: string, picture: boolean][] = [
	['Two new night trains start in March', 'rail.example.org', true],
	['Berlin to Paris is back', 'city.example.org', true],
	['A very long headline about seats, beds, compartments, breakfast, bicycles and everything else one may want to know before a night on the rails', 'long.example.org', true],
	['Timetable', 'times.example.org', false],
	['Tickets get cheaper', 'daily.example.org', true],
	['Packing for one night', 'packing.example.org', false],
	['Breakfast on board', 'food.example.org', true],
	[LAST, 'travel.example.org', true]
];

function searchChat(): FinishedChat {
	const searchId = randomUUID();
	const pages: StoredEmbed[] = PAGES.map(([title, site, picture]) => ({
		id: randomUUID(), type: 'website', appId: 'web', skillId: 'search', parentId: searchId,
		content: {
			type: 'website', app_id: 'web', skill_id: 'search', title, url: `https://${site}/page`,
			description: `${title}: what was written about it.`, ...(picture ? { preview_image_url: `https://${site}/photo.jpg` } : {})
		}
	}));
	const fence = '`'.repeat(3);
	return {
		id: randomUUID(), title: 'Night trains', question: 'Is there a night train to Paris?', icon: 'train', category: 'general_knowledge',
		at: Math.floor(Date.now() / 1000) - 600,
		answer: `${fence}json\n${JSON.stringify({ type: 'app_skill_use', embed_id: searchId, app_id: 'web', skill_id: 'search' })}\n${fence}\n\nYes, three times a week from March.`,
		embeds: [
			{
				id: searchId, type: 'app_skill_use', appId: 'web', skillId: 'search',
				content: { app_id: 'web', skill_id: 'search', status: 'finished', query: QUERY, input: { requests: [{ query: QUERY }] }, provider: 'Brave Search', result_count: pages.length, embed_ids: pages.map((p) => p.id) }
			},
			...pages
		]
	};
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

const scrolled = (full: Locator): Promise<number> => full.getByTestId('tl-page-scroll').evaluate((el: Element) => el.scrollTop);

// contract-test: tooling
test('a web search opens in the page frame, and a found page leads back to it', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(420_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const directly: string[] = [];
	page.on('request', (r: Request) => {
		if (new URL(r.url()).hostname.endsWith('example.org')) directly.push(r.url());
	});
	await page.route(/\/api\/v1\/image\?/, (route: Route) =>
		route.fulfill({ path: PHOTO, contentType: 'image/webp', headers: { 'access-control-allow-origin': '*' } })
	);
	await page.route(/\/api\/v1\/favicon\?/, (route: Route) => route.fulfill({ status: 404, body: '' }));
	await page.setViewportSize(DEVICES[0].size);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	const chat = searchChat();
	await storeFinishedChats(page, [chat]);

	const full = page.getByTestId('tl-embed-full');
	const title = full.getByTestId('tl-page-title');
	const tiles = full.getByTestId('tl-found-page');
	const openSearch = async (): Promise<void> => {
		const line = page.getByTestId('tl-steps-line').first();
		const step = page.getByTestId('tl-step-open').first();
		await expect(line).toBeVisible({ timeout: 90_000 });
		if (!(await step.isVisible())) await line.click();
		await step.click();
		await expect(title).toHaveText(QUERY, { timeout: 30_000 });
		await expect(tiles).toHaveCount(PAGES.length, { timeout: 30_000 });
	};

	for (const { name, size, columns } of DEVICES) {
		await test.step(`the search on ${name}`, async () => {
			await page.setViewportSize(size);
			await page.goto(`/dev/timeline?day=day&theme=light&card=${chat.id}&mode=chat`);
			await openSearch();
			await expect(full.getByTestId('tl-full-title')).toHaveText('Web');
			await expect(full.getByTestId('tl-page-source')).toHaveText(`${PAGES.length} pages, found with Brave Search`);
			await expect(tiles.locator('b'), 'in the order of the search').toHaveText(PAGES.map(([words]) => words));
			await expect(tiles.locator('small')).toHaveText(PAGES.map(([, site]) => site));
			await expect(full.getByTestId('tl-page-picture'), 'a list has no picture on top').toHaveCount(0);
			await expect(full.getByTestId('tl-page-go')).toHaveCount(0);
			await expect(full.getByTestId('tl-page-pen'), 'nothing to mark').toHaveCount(0);
			await expect(full.getByTestId('tl-page-talk')).toBeInViewport({ ratio: 1 });
			const lefts = await tiles.evaluateAll((all: Element[]) => all.map((el) => Math.round(el.getBoundingClientRect().left)));
			expect(new Set(lefts).size, 'tiles side by side').toBe(columns);
			expect(await full.getByTestId('tl-page-scroll').evaluate((el: Element) => el.scrollWidth - el.clientWidth), 'pixels cut off at the side').toBeLessThanOrEqual(0);
			await shot(page, testInfo, `search-${name}`);

			const last = tiles.filter({ hasText: LAST });
			await last.scrollIntoViewIfNeeded();
			await settled(page);
			const before = await scrolled(full);
			await last.click();
			await expect(title).toHaveText(LAST);
			await expect(full.getByTestId('tl-page-go')).toHaveAttribute('href', 'https://travel.example.org/page');
			await expect(title, 'a found page starts at its top').toBeInViewport();
			await shot(page, testInfo, `found-page-${name}`);
			await full.getByTestId('tl-full-back').click();
			await expect(title, 'one step back leads to the search').toHaveText(QUERY);
			await expect(tiles).toHaveCount(PAGES.length);
			expect(Math.abs((await scrolled(full)) - before), 'pixels the search moved meanwhile').toBeLessThanOrEqual(1);
			await tiles.first().click();
			await expect(title).toHaveText(PAGES[0][0]);
			await page.keyboard.press('Escape');
			await expect(title).toHaveText(QUERY);
			await page.keyboard.press('Escape');
			await expect(full).toHaveCount(0);
			await expect(page.getByTestId('tl-chat'), 'the next step back leads to the chat').toBeVisible();
		});
	}

	await test.step('dark, and the chat about the search', async () => {
		await page.setViewportSize(DEVICES[0].size);
		await page.goto(`/dev/timeline?day=day&theme=dark&card=${chat.id}&mode=chat`);
		await openSearch();
		await shot(page, testInfo, 'search-dark');
		await full.getByTestId('tl-page-talk').click();
		await expect(page.getByTestId('tl-page-pin')).toContainText(QUERY);
		await shot(page, testInfo, 'search-talk');
		await page.getByTestId('tl-page-pin-show').click();
		await expect(title).toHaveText(QUERY);
		await expect(tiles).toHaveCount(PAGES.length);
	});
	await test.step('the search is saved from the menu, as in the current view', async () => {
		const action = full.getByTestId('tl-full-menu').getByTestId('tl-full-action');
		await full.getByTestId('tl-full-more').click();
		await expect(action.filter({ hasText: 'Filter' }), 'the list here has nothing to filter with').toHaveCount(0);
		await shot(page, testInfo, 'search-menu');
		const stored = page.waitForResponse((r: Response) => r.url().includes('/saved-searches') && r.request().method() === 'POST');
		await action.filter({ hasText: 'Save this search' }).click();
		expect((await stored).ok(), 'the server keeps the search').toBe(true);
		await expect(async () => {
			if (!(await action.first().isVisible())) await full.getByTestId('tl-full-more').click();
			await expect(action.filter({ hasText: 'Saved search' })).toBeDisabled({ timeout: 1_000 });
		}).toPass({ timeout: 15_000 });
		await shot(page, testInfo, 'search-saved');
	});
	expect(directly, 'nothing is loaded from the found pages themselves').toEqual([]);
});
