/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=reading an article, no sound is played or recorded
/**
 * Learning from a Wikipedia article about a person, in the chat of the timeline: the interest is
 * stored once and encrypted, a picked question goes into the same chat with the person's name
 * readable, and words that were typed but not sent stay in the field.
 * The page of the article itself is covered by timeline/timeline-article.spec.ts, a question that
 * could not be sent by the unit tests of the article (full/article.test.ts).
 */
export {};
import type { Page, Request, Route, TestInfo } from '@playwright/test';

const { test, expect } = require('./helpers/cookie-audit');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('./signup-flow-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');

const { email, password, otpKey } = getTestAccount();
const TITLE = 'Ada Lovelace';
const QUESTION = 'How did Ada Lovelace contribute to computing?';
const DRAFT = 'My unfinished comparison of two engines';

/** The isolated stack cannot reach the encyclopedia, so the app's own two addresses answer with fixed words. */
async function answerForWikipedia(page: Page): Promise<void> {
	await page.route(/\/v1\/wikipedia\/summary\?/, (route: Route) =>
		route.fulfill({
			json: { title: TITLE, canonical_title: 'Ada_Lovelace', language: 'en', description: 'English mathematician', extract: 'Ada Lovelace explored symbolic computation.' }
		})
	);
	await page.route(/\/v1\/wikipedia\/learning\?/, (route: Route) =>
		route.fulfill({
			json: {
				canonical_title: TITLE, language: 'en', source_url: 'https://en.wikipedia.org/wiki/Ada_Lovelace', expires_in_seconds: 60,
				questions: [withMockMarker(QUESTION, 'wiki_learning_flow')], related_articles: []
			}
		})
	);
}

// contract-test: direct surface=gui.web assertions=wikipedia-mentions.learning.chat-and-memory
test('an interest is stored encrypted, and a question about a person goes into the same chat while the draft stays', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(300_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const stored: string[] = [];
	page.on('request', (request: Request) => {
		if (request.method() === 'POST' && request.url().includes('/v1/settings/encrypted-account')) stored.push(request.postData() ?? '');
	});
	const shot = async (name: string): Promise<void> => testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
	await answerForWikipedia(page);
	await installE2EServerContentOverrideGate(page, 'wiki-learning-flow');
	await loginToTestAccount(page);

	const field = page.getByTestId('tl-field');
	const mine = page.getByTestId('tl-msg-user');
	const answers = page.getByTestId('tl-msg-assistant');
	const article = page.getByTestId('tl-article');
	const openArticle = async (): Promise<void> => {
		await answers.first().getByTestId('wiki-inline-link').filter({ hasText: TITLE }).click({ timeout: 30_000 });
		await expect(article.getByTestId('tl-page-title')).toHaveText(TITLE);
	};

	await page.goto('/?day=day');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
	await page.getByTestId('tl-type').click();
	await expect(field).toBeFocused();
	await page.keyboard.insertText(withMockMarker('Help me explore Ada Lovelace.', 'wiki_learning_flow'));
	await page.getByTestId('tl-send').click();
	const card = page.locator('[data-testid="tl-card"][data-hero="true"]').filter({ hasText: TITLE });
	await expect(card).toHaveAttribute('data-state', 'done', { timeout: 90_000 });
	const chat = `/?card=${await card.getAttribute('data-card-id')}&mode=chat`;
	await page.goto(chat);
	await expect(answers).toHaveCount(1, { timeout: 30_000 });

	await test.step('the interest is stored once, and the server cannot read it', async () => {
		await openArticle();
		const before = stored.length;
		await article.getByTestId('tl-article-save').click();
		await expect(article.getByTestId('tl-article-saved')).toBeVisible({ timeout: 30_000 });
		const sent = stored.slice(before);
		expect(sent).toHaveLength(1);
		expect(JSON.parse(sent[0]).encrypted_settings).toBeTruthy();
		expect(sent[0]).not.toMatch(/Lovelace/);
		await shot('saved');
		await article.getByTestId('tl-full-back').click();
		await openArticle();
		await expect(article.getByTestId('tl-article-saved'), 'it is still saved when the article opens again').toBeVisible();
		await expect(article.getByTestId('tl-article-save')).toHaveCount(0);
		await article.getByTestId('tl-full-back').click();
		await expect(article).toHaveCount(0);
	});

	await test.step('the question goes into this chat with the name readable, and the draft stays', async () => {
		await page.getByTestId('tl-type').click();
		await expect(field).toBeFocused();
		await page.keyboard.insertText(DRAFT);
		await expect(field).toContainText(DRAFT);
		await openArticle();
		await article.getByTestId('tl-article-question').first().click();
		await expect(article).toHaveCount(0, { timeout: 60_000 });
		await expect(mine).toHaveCount(2);
		await expect(mine.last()).toContainText(QUESTION);
		await expect(mine.last().getByTestId('wiki-inline-link'), 'the article is named in clear words').toHaveText(TITLE);
		await expect(mine.last(), 'no stand-in for a name').not.toContainText('PERSON');
		await expect(answers).toHaveCount(2, { timeout: 90_000 });
		await expect(answers.last()).toContainText('symbolic computation');
		if (!(await field.isVisible())) await page.getByTestId('tl-type').click();
		await expect(field).toContainText(DRAFT);
		await shot('question-and-draft');
	});

	await test.step('after loading the page again both questions stand there in clear words', async () => {
		await page.goto(chat);
		await expect(mine).toHaveCount(2, { timeout: 30_000 });
		await expect(mine.last()).toContainText(QUESTION);
		await expect(mine.last().getByTestId('wiki-inline-link'), 'the article is named in clear words').toHaveText(TITLE);
		await expect(mine.last(), 'no stand-in for a name').not.toContainText('PERSON');
		await expect(answers).toHaveCount(2);
		await shot('after-loading-again');
	});
});
