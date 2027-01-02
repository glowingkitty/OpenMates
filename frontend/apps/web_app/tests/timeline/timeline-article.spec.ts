/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=reading an article, no sound is played or recorded
/**
 * A Wikipedia word in an answer opens its article in the page frame, on a phone, an iPad and a
 * laptop: photo, short description, first paragraph, source, questions, related articles, and the
 * row with pen, "Open in Wikipedia" and chat. Also without a photo, with a long title, with another
 * article than the word, and a question asked about it. The chat is stored by a client. The isolated
 * stack cannot reach the encyclopedia, so the app's own two addresses answer with fixed words.
 */
import type { Locator, Page, Request, Route, TestInfo } from '@playwright/test';
import { settled } from './helpers/settled';
import { storeFinishedChats, type FinishedChat } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');

const { email, password, otpKey } = getTestAccount();
const DEVICES = [
	{ name: 'phone', size: { width: 390, height: 844 } },
	{ name: 'ipad', size: { width: 820, height: 1180 } },
	{ name: 'laptop', size: { width: 1280, height: 800 } }
] as const;
const PHOTO = path.resolve(__dirname, '../../static/store-examples/travel-stays-2.webp');
const LONG = 'Convention on the International Trade in Endangered Species of Wild Fauna and Flora';
const QUESTION = 'How long is the bridge?';

const article = (title: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
	title, canonical_title: title.replaceAll(' ', '_'), language: 'en', description: 'Bridge in California',
	extract: `${title} is described here in its first paragraph. It opened in 1937 and is painted in a warm orange, so that ships can see it in the fog.`,
	thumbnail_url: 'https://pictures.example.org/photo.jpg', ...more
});
const ARTICLES: Record<string, Record<string, unknown>> = {
	Golden_Gate_Bridge: article('Golden Gate Bridge'),
	Baker_Beach: article('Baker Beach', { description: 'Beach in San Francisco', thumbnail_url: null }),
	[LONG.replaceAll(' ', '_')]: article(LONG, { description: 'Agreement between states' }),
	Alcatraz: article('Alcatraz Island (film)'),
	'Fort Point': article('Fort Point', { description: 'Fort below the bridge' })
};
const related = (title: string, description: string): Record<string, unknown> => ({
	title, canonical_title: title, language: 'en', description, thumbnail_url: 'https://pictures.example.org/photo.jpg'
});

/** `first`: the first question, read anew for each article; the one that is sent carries the test's reply. */
async function answerForWikipedia(page: Page, first: () => string): Promise<string[]> {
	const directly: string[] = [];
	page.on('request', (r: Request) => {
		if (/wikipedia\.org|wikimedia\.org|pictures\.example\.org/.test(new URL(r.url()).hostname)) directly.push(r.url());
	});
	await page.route(/\/v1\/wikipedia\/summary\?/, (route: Route) => {
		const found = ARTICLES[new URL(route.request().url()).searchParams.get('title') ?? ''];
		return found ? route.fulfill({ json: found }) : route.fulfill({ status: 404, json: {} });
	});
	await page.route(/\/v1\/wikipedia\/learning\?/, (route: Route) => {
		const title = new URL(route.request().url()).searchParams.get('title') ?? '';
		return route.fulfill({
			json: {
				canonical_title: title, language: 'en', source_url: '', expires_in_seconds: 60,
				questions: [first(), 'Why is it orange?', 'Who planned it, and how long did they build?'],
				related_articles: [related('Fort Point', 'Fort below the bridge'), related('Suspension bridge', 'Bridge that hangs from cables'), related('San Francisco', 'City in California')]
			}
		});
	});
	await page.route(/\/api\/v1\/image\?/, (route: Route) =>
		route.fulfill({ path: PHOTO, contentType: 'image/webp', headers: { 'access-control-allow-origin': '*' } })
	);
	return directly;
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

const cutAtTheSide = (own: Locator): Promise<number> =>
	own.getByTestId('tl-page-scroll').evaluate((el: Element) => el.scrollWidth - el.clientWidth);

// contract-test: tooling
test('a Wikipedia word opens its article in the page frame', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(420_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize(DEVICES[0].size);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	let question = QUESTION;
	const directly = await answerForWikipedia(page, () => question);
	const chat: FinishedChat = {
		id: randomUUID(), title: 'Evening at the bridge', question: 'Where is the best light?', icon: 'camera', category: 'general_knowledge',
		at: Math.floor(Date.now() / 1000) - 600, embeds: [],
		answer: `The [Golden Gate Bridge](wiki:Golden_Gate_Bridge) is best seen from [Baker Beach](wiki:Baker_Beach). Animals there are protected by the [${LONG}](wiki:${LONG.replaceAll(' ', '_')}). [Alcatraz](wiki:Alcatraz) lies behind it.`
	};
	await storeFinishedChats(page, [chat]);

	const own = page.getByTestId('tl-article');
	const open = async (word: string): Promise<void> => {
		await page.getByTestId('tl-msg-assistant').getByTestId('wiki-inline-link').filter({ hasText: word }).click({ timeout: 90_000 });
		await expect(own).toBeVisible();
		await expect(own.getByTestId('tl-article-loading')).toHaveCount(0);
	};
	const back = async (): Promise<void> => {
		await own.getByTestId('tl-full-back').click();
		await expect(own).toHaveCount(0);
		await expect(page.getByTestId('tl-chat')).toBeVisible();
	};

	for (const { name, size } of DEVICES) {
		await test.step(`the article on ${name}`, async () => {
			await page.setViewportSize(size);
			await page.goto(`/dev/timeline?day=day&theme=light&card=${chat.id}&mode=chat`);
			await open('Golden Gate Bridge');
			await expect(own.getByTestId('tl-full-title')).toHaveText('Wikipedia');
			await expect(own.getByTestId('tl-page-title')).toHaveText('Golden Gate Bridge');
			await expect(own.getByTestId('tl-page-source')).toHaveText('Bridge in California');
			await expect(own.getByTestId('tl-page-picture')).toHaveAttribute('data-look', 'picture');
			await expect(own.getByTestId('tl-article-text')).toContainText('It opened in 1937');
			await expect(own.getByTestId('tl-article-source')).toContainText('CC BY-SA');
			const go = own.getByTestId('tl-page-go');
			await expect(go).toHaveText('Open in Wikipedia');
			await expect(go).toHaveAttribute('href', 'https://en.wikipedia.org/wiki/Golden_Gate_Bridge');
			await expect(go).toBeInViewport({ ratio: 1 });
			await expect(own.getByTestId('tl-page-pen')).toBeInViewport({ ratio: 1 });
			await expect(own.getByTestId('tl-page-talk')).toBeInViewport({ ratio: 1 });
			await expect(own.getByTestId('tl-article-questions').getByRole('button')).toHaveCount(3);
			await expect(own.getByTestId('embed-preview'), 'nothing of the old view').toHaveCount(0);
			expect(await cutAtTheSide(own), 'pixels cut off at the side').toBeLessThanOrEqual(0);
			await shot(page, testInfo, `article-${name}`);
			await own.getByTestId('tl-article-related').scrollIntoViewIfNeeded();
			await own.getByTestId('tl-page-scroll').evaluate((el: Element) => el.scrollTo(0, el.scrollHeight));
			const tops = await own.getByTestId('tl-article-related').getByRole('button').evaluateAll((all: Element[]) => all.slice(0, 2).map((el) => el.querySelector('img')?.getBoundingClientRect().top));
			expect(tops[0], 'pictures side by side are level').toBe(tops[1]);
			await shot(page, testInfo, `article-${name}-end`);
			await own.getByTestId('tl-article-related').getByRole('button', { name: /Fort Point/ }).click();
			await expect(own.getByTestId('tl-page-title')).toHaveText('Fort Point');
			await expect(own.getByTestId('tl-page-title'), 'the next article starts at its top').toBeInViewport();
			await page.keyboard.press('Escape');
			await expect(own).toHaveCount(0);
			await expect(page.getByTestId('tl-chat'), 'one step back leads to the chat').toBeVisible();

			await open('Baker Beach');
			await expect(own.getByTestId('tl-page-picture'), 'without a photo the symbol stands there').toHaveAttribute('data-look', 'app');
			await shot(page, testInfo, `no-photo-${name}`);
			await back();
			await open('Convention');
			await expect(own.getByTestId('tl-page-title')).toHaveText(LONG);
			expect(await cutAtTheSide(own), 'a long title is not cut off').toBeLessThanOrEqual(0);
			await shot(page, testInfo, `long-title-${name}`);
			await back();
		});
	}

	await test.step('an article with another name than the word is not shown', async () => {
		await open('Alcatraz');
		await expect(own.getByTestId('tl-article-missing')).toBeVisible();
		await expect(own.getByTestId('tl-page-go')).toHaveCount(0);
		await expect(own.getByTestId('tl-page-talk')).toHaveCount(0);
		await expect(own.getByTestId('tl-page-pen'), 'nothing to mark').toHaveCount(0);
		await shot(page, testInfo, 'other-article');
		await back();
	});

	await test.step('dark, and the interest is saved', async () => {
		await page.setViewportSize(DEVICES[0].size);
		await page.goto(`/dev/timeline?day=day&theme=dark&card=${chat.id}&mode=chat`);
		await open('Golden Gate Bridge');
		await shot(page, testInfo, 'article-dark');
		await own.getByTestId('tl-article-save').click();
		await expect(own.getByTestId('tl-article-saved')).toBeVisible({ timeout: 30_000 });
		await shot(page, testInfo, 'article-dark-saved');
	});

	await test.step('the chat button keeps the article in view, and the next message names it', async () => {
		await own.getByTestId('tl-page-talk').click();
		await expect(page.getByTestId('tl-page-pin')).toContainText('Golden Gate Bridge');
		await shot(page, testInfo, 'talk');
		await page.getByTestId('tl-page-pin-show').click();
		await expect(own).toBeVisible();
		await back();
	});

	await test.step('a question goes into the chat and names the article', async () => {
		question = withMockMarker(QUESTION, 'chat_flow_capital', 'fast');
		await open('Golden Gate Bridge');
		await own.getByTestId('tl-article-questions').getByRole('button').first().click();
		await expect(own).toHaveCount(0, { timeout: 60_000 });
		const mine = page.getByTestId('tl-msg-user').filter({ hasText: QUESTION });
		await expect(mine).toHaveCount(1);
		await expect(mine).toContainText('Golden Gate Bridge');
		await shot(page, testInfo, 'question-sent');
	});
	expect(directly, 'nothing is asked of Wikipedia or another site directly').toEqual([]);
});
