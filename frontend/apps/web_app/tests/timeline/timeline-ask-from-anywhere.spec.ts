/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed and tapped questions only, no sound is played or recorded
/**
 * A new question brings the timeline to Now by itself (owner, 26 Dec), wherever the person was: far down
 * at the suggestions or far up in the past. The new card stands there with the question in its bubble.
 * At iPhone size for a tapped suggestion, typed words, a picture from the plus menu and words of a link;
 * the view glides, and with reduced motion it is there at once.
 */
export {};
import type { Browser, Page, TestInfo } from '@playwright/test';
import type { FinishedChat } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { createIsolatedBrowserContext, declareTestState, loginToTestAccount } = require('../helpers/chat-test-helpers');
const { settled } = require('./helpers/settled');
const { storeFinishedChats } = require('./helpers/store-finished-chats');
const { setChatTimes } = require('./helpers/isolated-chat-dates');
const { workflowApiUrl } = require('../helpers/workflow-cli-e2e-helpers');

const { email, password, otpKey } = getTestAccount();
const FRESH_DEVICE = declareTestState({
	auth: 'signs in again',
	browserStorage: 'fresh',
	account: 'the test account of this run',
	chat: 'only what the server brings',
	notifications: 'account defaults',
	securityReminders: 'account defaults'
});
const DAY = 86_400;
const OLDER: FinishedChat[] = [
	'Bread without kneading', 'Night train to Vienna', 'Tomatoes on the balcony', 'Tyres for the winter', 'Present for a teacher', 'Learning Spanish verbs',
	'Old photos in one album', 'Letter to the landlord', 'A quiet keyboard', 'Paint for the fence', 'Soup for ten people', 'Stars in December'
].map((title, i) => ({
	id: randomUUID(), title, icon: 'leaf', category: 'general_knowledge', at: Math.floor(Date.now() / 1000) - (i + 1) * DAY, embeds: [],
	question: `Please help me with this: ${title}`, answer: `Here is what I found for "${title}".`
}));
const REMINDERS = [
	'Water the plants', 'Call the plumber back', 'Book the train', 'Return the library books', 'Buy candles',
	'Renew the passport', 'Clean the bicycle', 'Send the parcel', 'Check the smoke alarm', 'Order firewood'
];

test.describe.configure({ retries: 0 });

/** Every place the list was drawn at. */
function tracePlaces(): void {
	const places: number[] = [];
	(window as unknown as { listPlaces: number[] }).listPlaces = places;
	const look = (): void => {
		const y = Math.round(document.querySelector('[data-testid="tl-scroll"]')?.scrollTop ?? 0);
		if (places.at(-1) !== y) places.push(y);
		requestAnimationFrame(look);
	};
	requestAnimationFrame(look);
}

// contract-test: tooling
test('a new question brings the timeline to Now from anywhere', async ({ page: first, browser }: { page: Page; browser: Browser }, testInfo: TestInfo) => {
	test.setTimeout(14 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(first);
	await storeFinishedChats(first, OLDER);
	// Enough planned things that "Next" is longer than the screen.
	for (const [i, prompt] of REMINDERS.entries()) {
		const stored = await first.request.post(`${workflowApiUrl()}/v1/apps/reminder/skills/set-reminder`, {
			data: {
				prompt, trigger_type: 'specific', timezone: 'UTC', response_type: 'simple', target_type: 'new_chat', new_chat_title: prompt,
				trigger_datetime: new Date(Date.now() + (26 + i * 5) * 3_600_000).toISOString()
			}
		});
		expect(stored.ok(), prompt).toBe(true);
	}
	await first.close();
	// Jobs that store the answers late would change a time again.
	await new Promise((resolve) => setTimeout(resolve, 10_000));
	await setChatTimes(Object.fromEntries(OLDER.map((c) => [c.id, c.at])));

	const context = await createIsolatedBrowserContext(browser, FRESH_DEVICE, { viewport: { width: 390, height: 844 } });
	const page: Page = await context.newPage();
	const pageErrors: string[] = [];
	page.on('pageerror', (e) => pageErrors.push(e.message.slice(0, 300)));
	await page.addInitScript(tracePlaces);
	await loginToTestAccount(page);

	const list = page.getByTestId('tl-scroll');
	const idea = page.getByTestId('tl-idea').first();
	const large = page.locator('[data-testid="tl-card"][data-hero="true"]');
	const attach = async (name: string): Promise<void> => {
		await settled(page);
		await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
	};
	const open = async (query: string): Promise<void> => {
		await page.goto(`/dev/timeline?${query}`);
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
		await expect(idea).toBeAttached({ timeout: 60_000 });
		await settled(page);
	};
	const goFar = async (end: 'top' | 'bottom'): Promise<void> => {
		await list.evaluate((el: HTMLElement, to: string) => (el.scrollTop = to === 'top' ? 0 : el.scrollHeight), end);
		await settled(page);
	};
	const cards = (): Promise<string[]> => page.getByTestId('tl-card').evaluateAll((all: Element[]) => all.map((c) => c.getAttribute('data-card-id') ?? ''));
	/** Asks from where the list stands and looks where it is afterwards. */
	const asks = async (name: string, question: string, ask: () => Promise<void>, far: number, hero = true): Promise<void> => {
		const before = await cards();
		const stood = await list.evaluate((el: HTMLElement) => el.scrollTop);
		await attach(`${name}-before`);
		await page.evaluate(() => (window as unknown as { listPlaces: number[] }).listPlaces.splice(0, Infinity));
		await ask();
		await expect.poll(async () => (await cards()).filter((id) => !before.includes(id)).length, { timeout: 60_000 }).toBe(1);
		const id = (await cards()).find((c) => !before.includes(c));
		const card = page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`);
		const inView = (): Promise<boolean> =>
			card.evaluate((el: HTMLElement) => {
				const [box, view] = [el.getBoundingClientRect(), el.closest('[data-testid="tl-scroll"]')!.getBoundingClientRect()];
				return box.top >= view.top - 1 && box.bottom <= view.bottom + 1;
			});
		await expect.poll(inView, { timeout: 5_000, message: `${name}: the new card is on the screen as a whole` }).toBe(true);
		if (hero) {
			await expect(large).toHaveAttribute('data-card-id', id ?? '');
			await expect(card).toContainText(question);
		}
		const places: number[] = await page.evaluate(() => (window as unknown as { listPlaces: number[] }).listPlaces);
		console.log(`[${name}] places ${places.length}: ${places.slice(0, 40).join(' ')}`);
		await attach(`${name}-after`);
		if (far) {
			expect(Math.abs((places.at(-1) ?? stood) - stood), `${name}: it was asked from far away`).toBeGreaterThan(far);
			expect(places.length, `${name}: the view glides`).toBeGreaterThan(5);
		}
		expect(await inView(), `${name}: and it stays there`).toBe(true);
	};
	const wordsOf = async (): Promise<string> => (await idea.innerText()).split('Ask:')[1].trim();
	const send = async (): Promise<void> => page.getByTestId('tl-send').click();

	await test.step('typed words, far up in the past', async () => {
		await open('day=day&theme=dark');
		await goFar('top');
		await page.getByTestId('tl-type').click();
		await page.getByTestId('tl-field').fill('Which birds stay here in winter?');
		await goFar('top');
		await asks('typed', 'Which birds stay here in winter?', send, 600);
	});
	await test.step('a suggestion, far down', async () => {
		await open('day=day&theme=light');
		await goFar('bottom');
		await asks('suggestion', await wordsOf(), () => idea.click(), 100);
	});
	await test.step('a picture from the plus menu, far down', async () => {
		await goFar('bottom');
		await page.getByTestId('tl-plus').click();
		await page.getByTestId('tl-plus-photo-input').setInputFiles({ name: 'garden.png', mimeType: 'image/png', buffer: await page.screenshot() });
		await expect(page.locator('[data-testid="tl-field"] img')).toBeVisible();
		await page.getByTestId('tl-field').focus();
		await page.keyboard.press('Control+End');
		await page.keyboard.type('What grows here?');
		await goFar('bottom');
		await asks('plus-menu', 'What grows here?', send, 600);
	});
	await test.step('a picture without words', async () => {
		await goFar('bottom');
		await page.getByTestId('tl-plus').click();
		await page.getByTestId('tl-plus-photo-input').setInputFiles({ name: 'garden.png', mimeType: 'image/png', buffer: await page.screenshot() });
		await expect(page.locator('[data-testid="tl-field"] img')).toBeVisible();
		await goFar('bottom');
		await asks('only-picture', '', send, 0);
	});
	await test.step('the words of a link, far up in the past', async () => {
		await goFar('top');
		const before = await cards();
		await page.evaluate(() => void (location.hash = `#new-message=${encodeURIComponent('Plan a walk along ')}`));
		await expect(page.getByTestId('tl-field')).toBeFocused();
		await page.keyboard.type('the river');
		await goFar('top');
		await settled(page);
		expect(await cards(), 'a link only writes the message: nothing is sent before the person taps Send').toEqual(before);
		await asks('link', 'Plan a walk along the river', send, 600);
		const names = page.getByTestId('tl-card');
		await expect(names.filter({ hasText: 'What grows here?' }).first()).toBeAttached();
		await expect(names.filter({ hasText: /\bPicture\b/ }).first(), 'a picture without words has a plain name').toBeAttached();
		await expect(names.filter({ hasText: /\[(Image|File|Audio|Recording)\]/ }), 'no placeholder in a name').toHaveCount(0);
	});
	await test.step('reduced motion: there at once', async () => {
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await open('day=day&theme=light');
		await goFar('bottom');
		await asks('reduced', await wordsOf(), () => idea.click(), 0);
		const places: number[] = await page.evaluate(() => (window as unknown as { listPlaces: number[] }).listPlaces);
		expect(places.length, 'a jump, no way there').toBeLessThan(6);
		await page.emulateMedia({ reducedMotion: 'no-preference' });
	});
	await test.step('in the morning, below the summary', async () => {
		await open('day=morning&theme=light');
		await goFar('bottom');
		await asks('morning', await wordsOf(), () => idea.click(), 100, false);
	});
	expect(pageErrors).toEqual([]);
	await context.close();
});
