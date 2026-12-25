/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers share CommonJS modules. */
/**
 * The common full screen frame around the app's existing full views, in Safari's engine on one
 * device, light and dark (each device has a test file of its own, or the test machine runs full): a web page and code, each opened by a tap on the
 * result in a real chat. Checks the header, that the old bar, the coloured banner and
 * the "Ask a follow-up" field are not shown, the menu with the view's own actions, that nothing is
 * cut off at the side, and the way back. The results are stored by a client; no inference runs.
 */
import type { Browser, Locator, Page, TestInfo } from '@playwright/test';
import type { FinishedChat } from './store-finished-chats';
import type { Device } from './webkit-devices';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../../helpers/cookie-audit');
const { getTestAccount } = require('../../signup-flow-helpers');
const { skipWithoutCredentials } = require('../../helpers/env-guard');
const { loginToTestAccount } = require('../../helpers/chat-test-helpers');
const { settled } = require('./settled');
const { storeFinishedChats } = require('./store-finished-chats');
const { launchWebkit, signedInDevice } = require('./webkit-devices');

const { email, password, otpKey } = getTestAccount();
const BASE = process.env.PLAYWRIGHT_TEST_BASE_URL || '';
const CODE = `import { readFile } from 'node:fs/promises';

/** Adds up the hours of each day in a small time sheet. */
export async function hoursPerDay(file: string): Promise<Map<string, number>> {
	const days = new Map<string, number>();
	for (const line of (await readFile(file, 'utf8')).split('\\n')) {
		const [day, hours] = line.split(',');
		if (day && hours) days.set(day, (days.get(day) ?? 0) + Number(hours));
	}
	return days;
}
`;

interface Case {
	name: string;
	chatId: string;
	/** Expected in the header. */
	title: RegExp;
	/** An action of the existing view that has to be in the menu. */
	action?: RegExp;
	/** It stands as the picture above the answer. */
	asPicture?: boolean;
}

function chatWith(title: string, question: string, words: string, embed: { type: string; appId: string; skillId: string; content: Record<string, unknown> }): FinishedChat {
	const id = randomUUID();
	const fence = '`'.repeat(3);
	return {
		id: randomUUID(), title, question, icon: 'book-open', category: 'general_knowledge', at: Math.floor(Date.now() / 1000) - 600,
		answer: `${fence}json\n${JSON.stringify({ type: embed.type, embed_id: id })}\n${fence}\n\n${words}`,
		embeds: [{ id, ...embed }]
	};
}

async function picture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

/** Counts how often a preview asks for its full view. */
async function countOpenings(page: Page): Promise<void> {
	await page.evaluate(() => {
		const seen = window as unknown as { openings: number };
		seen.openings = 0;
		for (const name of ['embedfullscreen', 'imagefullscreen']) document.addEventListener(name, () => (seen.openings += 1));
	});
}
const openings = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { openings: number }).openings);

/** The visible part of an element does not leave the screen at the side. */
async function sideOverflow(view: Locator): Promise<number> {
	return view.evaluate((el: Element) => {
		const port = el.querySelector('[data-testid="embed-scrollport"]');
		return port ? port.scrollWidth - port.clientWidth : -1;
	});
}

/** Opens, checks and closes both full views on this device. `first` stores the chats. */
export async function fullViewsOpenOn(device: Device, first: Page, testInfo: TestInfo): Promise<void> {
	test.setTimeout(30 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(first);
	await first.goto('/dev/timeline?day=day');
	await expect(first.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });

	const cases: Case[] = [];
	await test.step('a chat with a web page and one with code', async () => {
		const helper = await first.context().newPage();
		const web = chatWith('Restaurants nearby', 'Where can we eat tonight?', 'This guide has a good list.', {
			type: 'website', appId: 'web', skillId: 'search',
			content: {
				url: 'https://example.org/restaurants', title: 'Ten places for dinner by the river',
				description: 'From small wine bars to long tables under the trees: ten places that are open late, with prices and the best seats.',
				extra_snippets: ['Most kitchens close at ten, two of them stay open until midnight.', 'Book a table outside at least one day before.']
			}
		});
		const code = chatWith('Hours per day', 'Can you add up my hours?', 'This adds up the hours of each day.', {
			type: 'code', appId: 'code', skillId: 'code', content: { code: CODE, language: 'typescript', filename: 'hours.ts', line_count: CODE.split('\n').length }
		});
		await storeFinishedChats(helper, [web, code]);
		await helper.close();
		cases.push(
			{ name: 'web-page', chatId: web.id, title: /Ten places for dinner/, asPicture: true },
			{ name: 'code', chatId: code.id, title: /hours\.ts/, action: /copy/i }
		);
	});

	// Both engines at once can fill the test machine's memory, and the run is lost without a result.
	await first.goto('about:blank');
	const browser: Browser = await launchWebkit();
	try {
		const { context, page }: { context: { close(): Promise<void> }; page: Page } = await signedInDevice(browser, device);
		page.on('pageerror', (error) => console.log(`[page error] ${String(error).slice(0, 300)}`));
		for (const { name, chatId, title, action, asPicture } of cases) {
			await test.step(`${name} on ${device.name}`, async () => {
				await page.goto(`${BASE}/dev/timeline?day=day&card=${chatId}&mode=chat`);
				const inWords = page.getByTestId('tl-msg-assistant').locator('[data-embed-id], [data-testid="embed-preview"]').first();
				// A page is the picture above its answer, not a tile in the words as well.
				const preview = asPicture ? page.getByTestId('tl-chat-picture') : inWords;
				await expect(preview).toBeVisible({ timeout: 90_000 });
				if (asPicture) {
					await expect(preview).toHaveAttribute('data-made', /.+/, { timeout: 60_000 });
					await expect(inWords).toHaveCount(0);
				}
				await settled(page);
				const placeBefore = await preview.boundingBox();
				await countOpenings(page);
				const full = page.getByTestId('tl-embed-full');
				await preview.tap();
				await expect(full).toBeVisible({ timeout: 30_000 });
				expect(await openings(page), 'one tap opens it once').toBe(1);
				await expect(full.getByTestId('tl-full-title')).toHaveText(title, { timeout: 30_000 });
				await expect(full.getByTestId('embed-followup-composer')).toBeHidden();
				await expect(full.getByTestId('embed-top-bar').first()).toBeHidden();
				await expect(page.getByTestId('tl-plus'), 'the buttons below stay usable').toBeInViewport();
				for (const look of ['light', 'dark'] as const) {
					await page.emulateMedia({ colorScheme: look });
					await expect.poll(() => page.getByTestId('tl-ready').evaluate((el: Element) => el.classList.contains('dark'))).toBe(look === 'dark');
					await picture(page, testInfo, `full-${name}-${device.name}-${look}`);
				}
				expect(await sideOverflow(full.getByTestId('tl-full-view')), 'pixels cut off at the side').toBeLessThanOrEqual(0);
				await full.getByTestId('tl-full-more').tap();
				const menu = full.getByTestId('tl-full-menu');
				await expect(menu.getByTestId('tl-full-report')).toBeVisible();
				if (action) await expect(menu.getByTestId('tl-full-action').filter({ hasText: action })).toBeVisible();
				await picture(page, testInfo, `full-${name}-${device.name}-menu`);
				await page.keyboard.press('Escape');
				await expect(menu).toHaveCount(0);
				await expect(full, 'the first step back closes only the menu').toBeVisible();
				await page.emulateMedia({ colorScheme: 'light' });
				await full.getByTestId('tl-full-back').tap();
				await expect(full).toHaveCount(0);
				await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', chatId);
				await settled(page);
				await expect(preview, 'back at the result that was opened').toBeInViewport();
				const placeAfter = await preview.boundingBox();
				expect(Math.abs((placeAfter?.y ?? Infinity) - (placeBefore?.y ?? 0)), 'pixels it moved meanwhile').toBeLessThanOrEqual(1);
				if (asPicture) return;
				// A button inside the preview keeps its own meaning.
				await preview.getByTestId('preview-tools').first().locator('button').first().tap();
				await settled(page);
				await expect(full, 'another button of the preview does not open the full view').toHaveCount(0);
				expect(await openings(page)).toBe(1);
			});
		}
		await context.close();
	} finally {
		await browser.close();
	}
}
