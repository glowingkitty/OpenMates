/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers share CommonJS modules. */
/**
 * Someone without an account on the timeline (approved file: docs/design-concepts/timeline-2026-12/
 * first-steps/index.html, README "A. NEW ACCOUNT ... also for visitors without an account"). The app
 * is the real one; only the two answers of the server about guests are played here, because a test
 * server has no free budget and counts as self-hosted, where guests may not ask: whether a guest may
 * ask, and the stream of the answer.
 */
import type { Page, TestInfo } from '@playwright/test';

const { test, expect } = require('../../helpers/cookie-audit');
const { passWelcomeCard } = require('../../helpers/welcome-card');

const ADDRESS = 'mila.sommer@example.org';
const ANSWER = 'The moon is about 3,474 kilometres wide, a little more than a quarter of the Earth.';

export interface Server {
	/** Free questions are left. */
	free: boolean;
	/** What was sent, as the server would read it. */
	asked: string[];
}

export async function playServer(page: Page, server: Server): Promise<void> {
	const access = (): Record<string, unknown> => ({
		active: server.free,
		can_send_text: server.free,
		reason: server.free ? null : 'per_identity_exhausted',
		reset_at: new Date(Date.now() + 3_600_000).toISOString(),
		cta: ''
	});
	await page.route('**/v1/settings/server-status', async (route) => {
		const response = await route.fetch();
		await route.fulfill({ response, json: { ...(await response.json()), is_self_hosted: false, anonymous_free_usage: access() } });
	});
	await page.route('**/v1/anonymous/free-usage/status**', (route) => route.fulfill({ json: access() }));
	await page.exposeFunction('noteAsked', (words: string) => void server.asked.push(words));
	// Played inside the page: a routed answer comes in one piece, a real one word by word.
	await page.addInitScript((answer: string) => {
		const real = window.fetch.bind(window);
		window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (!url.includes('/v1/anonymous/chat/stream')) return real(input, init);
			const body = JSON.parse(String(init?.body)) as { client_chat_id: string; client_message_id: string; plaintext_message: string };
			await (window as unknown as { noteAsked: (words: string) => Promise<void> }).noteAsked(body.plaintext_message);
			const ids = { chat_id: body.client_chat_id, user_message_id: body.client_message_id, message_id: `${body.client_chat_id.slice(-10)}-${crypto.randomUUID()}` };
			const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
			return new Response(
				new ReadableStream({
					async start(controller) {
						const say = (event: object): void => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
						await wait(1_500);
						say({ type: 'ai_typing_started', ...ids, category: 'science', title: 'Size of the moon', icon_names: ['moon'] });
						const words = answer.split(' ');
						for (let i = 8; i < words.length + 8; i += 8) {
							await wait(400);
							say({ type: 'ai_message_chunk', ...ids, sequence: i / 8, full_content_so_far: words.slice(0, i).join(' '), is_final_chunk: i >= words.length });
						}
						say({ type: 'ai_task_ended', chatId: ids.chat_id, status: 'completed' });
						say({ type: 'completed', assistant: answer, messageId: ids.message_id, category: 'science' });
						controller.close();
					}
				}),
				{ status: 200, headers: { 'content-type': 'text/event-stream' } }
			);
		};
	}, ANSWER);
}

const open = (page: Page): Promise<unknown> => page.goto('/dev/timeline?day=day&theme=light');
const shoot = async (page: Page, testInfo: TestInfo, name: string): Promise<void> =>
	testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });

async function type(page: Page, words: string): Promise<void> {
	if (!(await page.getByTestId('tl-field').isVisible())) await page.getByTestId('tl-type').click();
	await page.getByTestId('tl-field').click();
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.insertText(words);
	await page.getByTestId('tl-send').click();
}

/** From the first screen to the login, all in one browser that never signed in. */
export async function visit(page: Page, testInfo: TestInfo, screen: string, size: { width: number; height: number }): Promise<void> {
	const server: Server = { free: true, asked: [] };
	await page.setViewportSize(size);
	await playServer(page, server);

	await test.step('no login first: the moving picture and two questions', async () => {
		await open(page);
		await expect(page.getByTestId('tl-first')).toContainText('Ask me anything', { timeout: 90_000 });
		await expect(page.getByTestId('tl-signed-out')).toHaveCount(0);
		await expect(page.getByTestId('tl-profile')).toBeVisible();
		await expect(page.getByTestId('tl-menu')).toBeHidden();
		// Without waiting: it may not even flash up when the picture opens.
		expect(await page.getByTestId('tl-jump-now').isVisible(), 'nothing to jump to').toBe(false);
		await shoot(page, testInfo, `visitor-${screen}-1-start`);
	});
	await test.step('a tapped question becomes the first card', async () => {
		await page.getByTestId('tl-first-question').first().dblclick();
		await expect(page.locator('[data-testid="tl-card"][data-hero="true"]')).toBeVisible({ timeout: 90_000 });
		await shoot(page, testInfo, `visitor-${screen}-2-on-its-way`);
		await expect(page.getByTestId('tl-first')).toHaveCount(0, { timeout: 60_000 });
		await expect(page.getByTestId('tl-card'), 'two taps make one card').toHaveCount(1);
		await expect(page.getByTestId('tl-starter')).toHaveCount(4);
		await expect(page.getByTestId('tl-starter').last()).toHaveCSS('opacity', '1');
		expect(server.asked).toEqual(['How big is the moon?']);
		await shoot(page, testInfo, `visitor-${screen}-3-answered`);
	});
	await test.step('the chat goes on, and what is private stays on the device', async () => {
		await page.getByTestId('tl-card').first().click();
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(1, { timeout: 60_000 });
		await type(page, `Write to ${ADDRESS} how far away it is.`);
		await expect.poll(() => server.asked.length, { timeout: 90_000 }).toBe(2);
		expect(server.asked[1]).toContain('how far away it is');
		expect(server.asked[1], 'the address was hidden before it was sent').not.toContain(ADDRESS);
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(2);
		await expect(page.getByText('a little more than a quarter', { exact: false }), 'both answers are there').toHaveCount(2, { timeout: 60_000 });
		const bubbles = await page.getByTestId(/^tl-msg-(user|assistant)$/).allInnerTexts();
		expect(bubbles.filter((words: string) => words.trim() === ''), 'no empty bubble').toEqual([]);
		await shoot(page, testInfo, `visitor-${screen}-4-chat`);
	});
	await test.step('the chats are still there after a reload', async () => {
		await open(page);
		await expect(page.getByTestId('tl-card')).toHaveCount(1, { timeout: 90_000 });
		await expect(page.getByTestId('tl-first')).toHaveCount(0);
	});
	await test.step('an address of something that belongs to an account leads to the login', async () => {
		for (const view of ['settings', 'projects', 'tasks', 'workflows']) {
			await page.goto(`/dev/timeline?view=${view}&day=day&theme=light`);
			await expect(page.getByTestId('tl-signed-out'), view).toBeVisible({ timeout: 60_000 });
			await expect(page.getByTestId('tl-stage'), `nothing of ${view} is drawn`).toHaveCount(0);
		}
		await open(page);
		await expect(page.getByTestId('tl-card'), 'the way back to the visit').toHaveCount(1, { timeout: 90_000 });
	});
	await test.step('used up: the words stay, the reason stands above them, one tap leads to the login', async () => {
		server.free = false;
		await type(page, 'And how far is Mars?');
		const line = page.getByTestId('tl-needs-account');
		await expect(line).toHaveText('Not sent yet. Free messages without an account are used up for now. Sign up to keep chatting.', { timeout: 90_000 });
		await expect(page.getByTestId('tl-field')).toHaveText('And how far is Mars?');
		await expect(page.getByTestId('tl-card'), 'no card without a question sent').toHaveCount(1);
		expect(server.asked).toHaveLength(2);
		const reason = await line.boundingBox();
		const words = await page.getByTestId('tl-field').boundingBox();
		// The line reaches 12px into its surroundings to be easy to tap.
		expect(reason && words && reason.y + reason.height - 12 <= words.y, 'the reason does not lie over the words').toBe(true);
		await shoot(page, testInfo, `visitor-${screen}-5-used-up`);
		await line.click();
		await passWelcomeCard(page);
		await expect(page.getByTestId('tl-signed-out').locator('input[type="email"]')).toBeVisible({ timeout: 30_000 });
		await shoot(page, testInfo, `visitor-${screen}-6-login`);
	});
	await test.step('whoever signed in here before is asked to log in', async () => {
		server.free = true;
		await page.evaluate(() => localStorage.setItem('openmates:last-auth-method', 'email'));
		await open(page);
		await expect(page.getByTestId('tl-signed-out')).toBeVisible({ timeout: 60_000 });
		await expect(page.getByTestId('tl-first')).toHaveCount(0);
	});
}

/** Morning and evening begin with a summary of finished chats; without any, the first screen stands there as well. */
export async function visitInTheEvening(page: Page, testInfo: TestInfo, screen: string, size: { width: number; height: number }): Promise<void> {
	const server: Server = { free: true, asked: [] };
	await page.setViewportSize(size);
	await playServer(page, server);
	for (const part of ['morning', 'evening']) {
		await page.goto(`/dev/timeline?day=${part}&theme=light`);
		await expect(page.getByTestId('tl-first'), part).toContainText('Ask me anything', { timeout: 90_000 });
		await expect(page.getByTestId('tl-summary-card'), part).toHaveCount(0);
		await shoot(page, testInfo, `visitor-${screen}-8-${part}`);
	}
	await page.goto('/dev/timeline?day=evening&summary=evening&theme=light');
	await expect(page.getByTestId('tl-first'), 'an address of an empty summary').toContainText('Ask me anything', { timeout: 90_000 });
	await expect(page.getByTestId('tl-summary')).toHaveCount(0);
	await page.getByTestId('tl-first-question').first().click();
	await expect(page.getByTestId('tl-first'), 'the picture has made room').toHaveCount(0, { timeout: 90_000 });
	// By the real clock a chat of this moment belongs to the evening summary, or late at night to its day.
	await expect(page.getByTestId('tl-stage')).toContainText('Size of the moon', { timeout: 60_000 });
	expect(server.asked).toEqual(['How big is the moon?']);
	await shoot(page, testInfo, `visitor-${screen}-9-evening-answered`);
	// From the second chat on the ideas take the place of the four fixed questions, as with an account.
	await page.getByTestId('tl-starter').first().click();
	await expect.poll(() => server.asked.length, { timeout: 90_000 }).toBe(2);
	const idea = page.getByTestId('tl-idea').first();
	await expect(idea, 'ideas to ask').toBeVisible({ timeout: 90_000 });
	await expect(page.getByTestId('tl-starter')).toHaveCount(0);
	await idea.scrollIntoViewIfNeeded();
	await shoot(page, testInfo, `visitor-${screen}-10-ideas`);
	await idea.click();
	await expect.poll(() => server.asked.length, { timeout: 90_000 }).toBe(3);
	expect(new Set(server.asked).size, 'three different questions').toBe(3);
}

/** The very first question comes too late for today: the picture stays full, as in the approved file (A4). */
export async function visitUsedUp(page: Page, testInfo: TestInfo, screen: string, size: { width: number; height: number }): Promise<void> {
	const server: Server = { free: false, asked: [] };
	await page.setViewportSize(size);
	await playServer(page, server);
	await open(page);
	await page.getByTestId('tl-first-question').first().click({ timeout: 90_000 });
	await expect(page.getByTestId('tl-needs-account')).toBeVisible({ timeout: 90_000 });
	await expect(page.getByTestId('tl-field'), 'the words are kept').toHaveText('How big is the moon?');
	await expect(page.getByTestId('tl-card')).toHaveCount(0);
	await expect(page.getByTestId('tl-first')).toContainText('Ask me anything');
	expect(server.asked, 'nothing was sent').toEqual([]);
	await shoot(page, testInfo, `visitor-${screen}-7-used-up-first`);
}
