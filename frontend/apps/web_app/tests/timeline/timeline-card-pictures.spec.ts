/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=no_sound_in_this_flow
/**
 * Every card of an ordinary account, mostly text chats, shows a picture of its chat: seen by a
 * device that signs in afresh and holds none of the messages. The pictures are then kept
 * encrypted, are there at once on the next visit without asking for messages again, and are gone
 * after signing out. A picture found on another site stands on its card with the name of that
 * site, a page made for the answer is the picture itself. Screens of a phone, an upright iPad and a
 * laptop are attached.
 */
export {};
import type { Browser, Page, Request, Route, TestInfo } from '@playwright/test';
import type { SeededChat } from './helpers/seed-everyday';

const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { createIsolatedBrowserContext, declareTestState, loginToTestAccount } = require('../helpers/chat-test-helpers');
const { seedEveryday } = require('./helpers/seed-everyday');
const { settled } = require('./helpers/settled');
const { storeFinishedChats } = require('./helpers/store-finished-chats');

// The seeded account can be filled only once.
test.describe.configure({ retries: 0 });

const { email, password, otpKey } = getTestAccount();
const PHONE = { width: 390, height: 844 };
const DEVICES = [
	['ipad', { width: 820, height: 1180 }],
	['laptop', { width: 1280, height: 800 }]
] as const;
const SCREENS = 4;
/** The queue starts at most four reads a second; a little room for the clock of the test. */
const MOST_PER_SECOND = 5;
const freshDevice = declareTestState({
	auth: 'fresh login with the same test account',
	browserStorage: 'fresh',
	account: 'disposable isolated test account',
	chat: 'seeded chats already saved on the server, their dates set in the test database',
	notifications: 'none',
	securityReminders: 'none'
});

interface Look {
	id: string;
	state: string;
	layout: string;
	words: string;
	cut: boolean;
}

/** What the picture of every card on the screen shows. */
const looks = (page: Page): Promise<Look[]> =>
	page.getByTestId('tl-card-pic').evaluateAll((pics: Element[]) =>
		pics.flatMap((pic) => {
			const id = pic.closest('[data-card-id]')?.getAttribute('data-card-id');
			const box = pic.getBoundingClientRect();
			if (!id || box.bottom < 0 || box.top > innerHeight) return [];
			return [{
				id,
				state: pic.classList.contains('none') ? 'symbol' : (pic.getAttribute('data-picture') ?? 'title'),
				layout: pic.getAttribute('data-drawn') ?? '',
				words: (pic.textContent ?? '').replace(/\s+/g, ' ').trim(),
				cut: box.right > innerWidth + 1 || box.left < -1
			}];
		})
	);

const kept = (page: Page): Promise<{ id: string; data: string }[]> =>
	page.evaluate(
		() =>
			new Promise<{ id: string; data: string }[]>((resolve, reject) => {
				const open = indexedDB.open('timeline_card_pictures');
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					if (!db.objectStoreNames.contains('pictures')) {
						db.close();
						return resolve([]);
					}
					const all = db.transaction('pictures').objectStore('pictures').getAll();
					all.onsuccess = () => {
						db.close();
						resolve(all.result);
					};
					all.onerror = () => reject(all.error);
				};
			})
	);

const FOUND_PHOTO = path.resolve(__dirname, '../../static/store-examples/travel-stays-1.webp');
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#efe3cf;color:#2b2118;font-family:sans-serif}
main{height:625px;padding:56px;box-sizing:border-box}b{display:block;font-size:190px;line-height:1;color:#8a3b1c}p{font-size:44px;margin:0}</style></head>
<body><main><p>14 March</p><b>1879</b><p>Ulm, Germany</p></main></body></html>`;

/** Two chats with the results new answers bring: a picture found on another site, and a page made for the answer. */
async function storeNewResults(page: Page): Promise<{ found: string; made: string }> {
	const [found, made, search, image, code]: string[] = Array.from({ length: 5 }, () => randomUUID());
	const answer = (reference: Record<string, string>, words: string): string =>
		`${'```'}json\n${JSON.stringify(reference)}\n${'```'}\n\n${words}`;
	const at = Math.floor(Date.now() / 1000) - 20;
	await storeFinishedChats(page, [
		{
			id: found, title: 'Cabin at the lake', question: 'Show me a cabin at a lake', icon: 'search', category: 'general_knowledge', at,
			answer: answer({ type: 'app_skill_use', embed_id: search, app_id: 'images', skill_id: 'search' }, 'This one stands right at the water.'),
			embeds: [
				{ id: search, type: 'app_skill_use', appId: 'images', skillId: 'search',
					content: { app_id: 'images', skill_id: 'search', status: 'finished', query: 'cabin at a lake', provider: 'Example search', embed_ids: image, result_count: 1 } },
				{ id: image, type: 'image_result', appId: 'images', skillId: 'search', parentId: search,
					content: { type: 'image_result', app_id: 'images', skill_id: 'search', title: 'Cabin at the lake', status: 'finished',
						image_url: 'https://pictures.example.org/cabin.webp', thumbnail_url: 'https://pictures.example.org/cabin-small.webp',
						source_page_url: 'https://example.org/cabins/1', source: 'example.org' } }
			]
		},
		{
			id: made, title: 'Birthday of Einstein', question: 'When was Einstein born?', icon: 'calendar', category: 'general_knowledge', at: at + 5,
			answer: answer({ type: 'code', embed_id: code }, 'Albert Einstein was born on 14 March 1879 in Ulm.'),
			embeds: [{ id: code, type: 'code', appId: 'code', skillId: 'code',
				content: { type: 'code', app_id: 'code', skill_id: 'code', language: 'html', code: PAGE, filename: 'answer.html', status: 'finished' } }]
		}
	]);
	return { found, made };
}

async function openTimeline(page: Page): Promise<void> {
	await page.goto('/dev/timeline');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await expect(page.getByTestId('tl-card').first()).toBeVisible({ timeout: 30_000 });
}

// contract-test: tooling
test('timeline: every chat of an ordinary account shows its picture, kept encrypted and gone after signing out', async (
	{ page, browser }: { page: Page; browser: Browser },
	testInfo: TestInfo
) => {
	test.setTimeout(19 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(page);
	const { chats }: { chats: SeededChat[] } = await seedEveryday(page);
	const byId = new Map(chats.map((chat) => [chat.id, chat]));
	const results = await storeNewResults(page);

	const context = await createIsolatedBrowserContext(browser, freshDevice, { viewport: PHONE });
	const own: Page = await context.newPage();
	await loginToTestAccount(own);
	// The isolated stack has no way to other sites: the app's own image address answers with a photo.
	const askedImages: string[] = [];
	await own.route(/\/api\/v1\/image\?/, (route: Route) => {
		askedImages.push(new URL(route.request().url()).searchParams.get('url') ?? '');
		return route.fulfill({ path: FOUND_PHOTO, contentType: 'image/webp', headers: { 'access-control-allow-origin': '*' } });
	});
	const reads: number[] = [];
	own.on('request', (r: Request) => {
		if (/\/messages\/window/.test(r.url())) reads.push(Date.now());
	});

	const problems: string[] = [];
	const picture = (id: string) => own.locator(`[data-card-id="${id}"]`).getByTestId('tl-card-pic').first();
	const expectNewResults = async (): Promise<void> => {
		await expect(picture(results.made)).toHaveAttribute('data-picture', 'web_page', { timeout: 45_000 });
		// The photo itself, through the app's own image address, not a drawing of the search result.
		await expect(picture(results.found).locator('.shot')).toHaveCSS('background-image', /\/api\/v1\/image\?.*cabin\.webp/, { timeout: 45_000 });
		await expect(picture(results.found).getByTestId('tl-card-pic-source')).toHaveText('example.org');
	};
	const seen = new Map<string, Look>();
	const waitForPictures = async (where: string): Promise<void> => {
		const waiting = async (): Promise<string[]> =>
			(await looks(own)).filter((l) => byId.has(l.id) && l.state === 'title').map((l) => byId.get(l.id)?.title ?? l.id);
		await expect.poll(waiting, { timeout: 45_000, message: `cards still without a picture: ${where}` }).toEqual([]);
		await settled(own);
		for (const l of await looks(own)) {
			const chat = byId.get(l.id);
			if (!chat) continue;
			seen.set(l.id, l);
			if (l.state === 'symbol') problems.push(`${where}: "${chat.title}" shows only a symbol`);
			if (l.state === 'drawn' && !l.words) problems.push(`${where}: "${chat.title}" has an empty picture`);
			if (l.cut) problems.push(`${where}: "${chat.title}" is cut off at the side`);
		}
	};
	const shoot = async (name: string): Promise<void> =>
		testInfo.attach(`${name}.png`, { body: await own.screenshot(), contentType: 'image/png' });

	await test.step('a phone that signs in afresh', async () => {
		await openTimeline(own);
		await shoot('phone-light-first-moment');
		for (let screen = 0; screen < SCREENS; screen++) {
			if (screen > 0) {
				await own.getByTestId('tl-scroll').evaluate((list: HTMLElement) => {
					list.scrollTop -= list.clientHeight * 0.8;
				});
				await settled(own);
			}
			if (screen === 0) await expectNewResults();
			await waitForPictures(`phone, screen ${screen}`);
			await shoot(`phone-light-${screen}`);
		}
	});
	const most = Math.max(0, ...reads.map((at) => reads.filter((other) => other >= at && other < at + 1000).length));
	const firstVisit = reads.length;

	await test.step('kept encrypted, and there on the next visit without asking again', async () => {
		await expect.poll(async () => (await kept(own)).length, { timeout: 15_000 }).toBeGreaterThan(8);
		const rows = await kept(own);
		const stored = JSON.stringify(rows);
		for (const l of seen.values()) {
			const words = l.words.slice(0, 24);
			if (words.length >= 12) expect(stored.includes(words), 'a kept picture is not readable').toBe(false);
		}
		expect(stored).not.toContain('heading');
		reads.length = 0;
		await openTimeline(own);
		await expectNewResults();
		await waitForPictures('phone, second visit');
	});
	const secondVisit = reads.length;

	await test.step('iPad, laptop and dark', async () => {
		await own.emulateMedia({ colorScheme: 'dark' });
		await waitForPictures('phone, dark');
		await shoot('phone-dark');
		for (const [device, size] of DEVICES) {
			await own.setViewportSize(size);
			for (const look of ['light', 'dark'] as const) {
				await own.emulateMedia({ colorScheme: look });
				await openTimeline(own);
				await waitForPictures(`${device}, ${look}`);
				await shoot(`${device}-${look}`);
			}
		}
	});

	await testInfo.attach('card-pictures.json', {
		body: JSON.stringify({ firstVisit, mostPerSecond: most, secondVisit, seen: [...seen.values()], problems }, null, 1),
		contentType: 'application/json'
	});

	await test.step('nothing is left after signing out', async () => {
		await own.goto('/');
		const settings = own.locator('[data-testid="settings-menu"].visible');
		await expect(own.getByTestId('profile-container')).toBeVisible({ timeout: 60_000 });
		await own.getByTestId('profile-container').click();
		await expect(settings).toBeVisible({ timeout: 15_000 });
		await own.getByRole('menuitem', { name: /logout|abmelden/i }).click();
		await expect(own.locator('[data-authenticated="true"]')).toHaveCount(0, { timeout: 30_000 });
		// Signed out on a page that never showed the timeline: the pictures go with the key, not at the next visit.
		await expect.poll(async () => (await kept(own)).length, { timeout: 30_000 }).toBe(0);
	});

	expect(problems).toEqual([]);
	expect(askedImages, 'the found picture comes through the app, never from the other site').toContain('https://pictures.example.org/cabin.webp');
	expect(seen.size, 'many different chats were looked at').toBeGreaterThan(15);
	expect(new Set([...seen.values()].map((l) => l.layout)).size, 'kinds of pictures').toBeGreaterThanOrEqual(4);
	expect(most, 'reads of messages in one second').toBeLessThanOrEqual(MOST_PER_SECOND);
	expect(secondVisit, 'reads of messages on the second visit').toBe(0);
	await context.close();
});
