/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=no_sound_in_this_flow
/**
 * Every card of an ordinary account, mostly text chats, shows a picture of its chat: seen by a
 * device that signs in afresh and holds none of the messages. The pictures are then kept
 * encrypted, are there at once on the next visit without asking for messages again, and are gone
 * after signing out. A picture found on another site stands on its card with the name of that
 * site, a page made for the answer is the picture itself, and a comparison shows at least two
 * things side by side. A picture that never comes makes room for the answer, and an answer that
 * failed never becomes a card's words. Screens of a phone, an upright iPad and a laptop are attached.
 */
export {};
import type { Browser, Page, Request, Route, TestInfo } from '@playwright/test';
import type { SeededChat } from './helpers/seed-everyday';

const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { createIsolatedBrowserContext, declareTestState, loginToTestAccount } = require('../helpers/chat-test-helpers');
const { fileInto, seedEveryday } = require('./helpers/seed-everyday');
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
/** Scrolled again on the next visit: every card near these was waited for on the first one. */
const SCREENS_AGAIN = 2;
/** The rule of the queue: four reads a second, and what the first screen needs may start this much earlier. */
const EARLY = 16;
const PER_SECOND = 4;
/** The first read, and one more for the way of a request to the clock of this test. */
const ROOM = 2;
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
	/** Hue of a drawn picture. */
	hue: string;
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
				hue: pic.querySelector<HTMLElement>('[data-testid="tl-drawn"]')?.style.getPropertyValue('--h') ?? '',
				cut: box.right > innerWidth + 1 || box.left < -1
			}];
		})
	);

const kept = (page: Page): Promise<{ id: string; data: string; photo?: true }[]> =>
	page.evaluate(
		() =>
			new Promise<{ id: string; data: string; photo?: true }[]>((resolve, reject) => {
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

const FOUND_PHOTO = path.resolve(__dirname, '../../static/store-examples/travel-stays-2.webp');
const OTHER_PHOTO = path.resolve(__dirname, '../../static/store-examples/travel-stays-1.webp');
const asAddress = (file: string): string => `data:image/webp;base64,${readFileSync(file).toString('base64')}`;

/** How far the photo on a card is from the found one and from another one: mean difference of a colour, 0 to 255. */
const photoOnCard = (shot: Element, [found, other]: string[]): Promise<{ from: string; found: number; other: number }> => {
	const SIDE = 24;
	const dots = async (url: string): Promise<Uint8ClampedArray> => {
		const image = new Image();
		image.src = url;
		await image.decode();
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = SIDE;
		const context = canvas.getContext('2d') as CanvasRenderingContext2D;
		context.imageSmoothingQuality = 'high';
		context.drawImage(image, 0, 0, SIDE, SIDE);
		return context.getImageData(0, 0, SIDE, SIDE).data;
	};
	const apart = (a: Uint8ClampedArray, b: Uint8ClampedArray): number => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
	const url = /^url\("(.*)"\)$/.exec(getComputedStyle(shot).backgroundImage)?.[1] ?? '';
	return Promise.all([url, found, other].map(dots)).then(([shown, one, two]) => ({ from: url.split(':')[0], found: apart(shown, one), other: apart(shown, two) }));
};
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#efe3cf;color:#2b2118;font-family:sans-serif}
main{height:625px;padding:56px;box-sizing:border-box}b{display:block;font-size:190px;line-height:1;color:#8a3b1c}p{font-size:44px;margin:0}</style></head>
<body><main><p>14 March</p><b>1879</b><p>Ulm, Germany</p></main></body></html>`;

/** The image address answers neither with a picture nor with an error. */
const NEVER_COMES = 'https://pictures.example.org/never-comes.webp';

const COMPARISON = `Here is how the three compare:

| Property | Oak | Laminate | Stone |
|---|---|---|---|
| Price per metre | 180 € | 45 € | 320 € |
| Scratches | Can be sanded | Stay visible | Very rare |
| Care | Oil twice a year | Wipe only | Seal once |

For a kitchen that is used a lot, oak is a good middle way.`;

/**
 * Five chats with what new answers bring: a picture found on another site, a page made for the
 * answer, a comparison, a found picture that never comes, and an answer that failed. The two newest
 * chats are lists of one project, so that its cards stand side by side at every visit.
 */
async function storeNewResults(
	page: Page,
	project: string
): Promise<{ found: string; made: string; compared: string; stuck: string; failed: string; neighbours: { id: string; title: string; at: number }[] }> {
	const [found, made, search, image, code, compared, stuck, stuckSearch, stuckImage, failed]: string[] = Array.from({ length: 10 }, () => randomUUID());
	const answer = (reference: Record<string, string>, words: string): string =>
		`${'```'}json\n${JSON.stringify(reference)}\n${'```'}\n\n${words}`;
	const at = Math.floor(Date.now() / 1000) - 20;
	const neighbours = [
		{ id: randomUUID() as string, title: 'Paint for the kitchen walls', at: at + 10 },
		{ id: randomUUID() as string, title: 'Tiles behind the stove', at: at + 15 }
	];
	await storeFinishedChats(page, [
		{
			id: failed, title: 'Opening hours of the pool', question: 'When does the swimming pool open on Sunday?', icon: 'search', category: 'general_knowledge',
			at: at - 15, answer: 'chat.an_error_occured', embeds: []
		},
		{
			id: stuck, title: 'Lighthouse in the north', question: 'Show me a lighthouse in the north', icon: 'search', category: 'general_knowledge', at: at - 10,
			answer: answer({ type: 'app_skill_use', embed_id: stuckSearch, app_id: 'images', skill_id: 'search' }, 'The white lighthouse stands on the outermost rock.'),
			embeds: [
				{ id: stuckSearch, type: 'app_skill_use', appId: 'images', skillId: 'search',
					content: { app_id: 'images', skill_id: 'search', status: 'finished', query: 'lighthouse in the north', provider: 'Example search', embed_ids: stuckImage, result_count: 1 } },
				{ id: stuckImage, type: 'image_result', appId: 'images', skillId: 'search', parentId: stuckSearch,
					content: { type: 'image_result', app_id: 'images', skill_id: 'search', title: 'Lighthouse in the north', status: 'finished',
						image_url: NEVER_COMES, thumbnail_url: NEVER_COMES, source_page_url: 'https://example.org/lighthouses/1', source: 'example.org' } }
			]
		},
		{
			id: compared, title: 'Three worktops compared', question: 'Oak, laminate or stone for the kitchen?', icon: 'home', category: 'general_knowledge',
			at: at - 5, answer: COMPARISON, embeds: []
		},
		{
			id: found, title: 'Cabin in the mountains', question: 'Show me a cabin in the mountains', icon: 'search', category: 'general_knowledge', at,
			answer: answer({ type: 'app_skill_use', embed_id: search, app_id: 'images', skill_id: 'search' }, 'This one stands right at the edge of the forest.'),
			embeds: [
				{ id: search, type: 'app_skill_use', appId: 'images', skillId: 'search',
					content: { app_id: 'images', skill_id: 'search', status: 'finished', query: 'cabin in the mountains', provider: 'Example search', embed_ids: image, result_count: 1 } },
				{ id: image, type: 'image_result', appId: 'images', skillId: 'search', parentId: search,
					content: { type: 'image_result', app_id: 'images', skill_id: 'search', title: 'Cabin in the mountains', status: 'finished',
						image_url: 'https://pictures.example.org/cabin.webp', thumbnail_url: 'https://pictures.example.org/cabin-small.webp',
						source_page_url: 'https://example.org/cabins/1', source: 'example.org' } }
			]
		},
		{
			id: made, title: 'Birthday of Einstein', question: 'When was Einstein born?', icon: 'calendar', category: 'general_knowledge', at: at + 5,
			answer: answer({ type: 'code', embed_id: code }, 'Albert Einstein was born on 14 March 1879 in Ulm.'),
			embeds: [{ id: code, type: 'code', appId: 'code', skillId: 'code',
				content: { type: 'code', app_id: 'code', skill_id: 'code', language: 'html', code: PAGE, filename: 'answer.html', status: 'finished' } }]
		},
		{ ...neighbours[0], question: 'Which paint is right for a kitchen?', icon: 'paintbrush', category: 'design', answer: '- Washable paint\n- A primer\n- Masking tape', embeds: [] },
		{ ...neighbours[1], question: 'What do I need to tile the wall behind the stove?', icon: 'hammer', category: 'finance', answer: '- White tiles\n- Tile adhesive\n- Grout', embeds: [] }
	], async (apiUrl: string, home: string) => fileInto(apiUrl, home, project, neighbours));
	return { found, made, compared, stuck, failed, neighbours };
}

/** What is wrong with a drawn comparison: too few things side by side, or a heading that does not stand above its column. */
const tableProblems = (table: Element): string[] => {
	const rows = [...table.querySelectorAll<HTMLElement>('.dp-row')].filter((row) => row.getClientRects().length > 0);
	const wrong: string[] = [];
	if (rows.length < 3) wrong.push(`${rows.length} rows`);
	const names = [...(rows[0]?.querySelectorAll('.dp-cell') ?? [])];
	if (names.length < 3) wrong.push(`${names.length} columns`);
	if (rows[0] && getComputedStyle(rows[0]).backgroundColor !== 'rgba(0, 0, 0, 0)') wrong.push('a box behind the headings');
	rows.slice(1).forEach((row, r) =>
		[...row.querySelectorAll('.dp-cell')].forEach((cell, c) => {
			const above = names[c]?.getBoundingClientRect();
			const box = cell.getBoundingClientRect();
			if (!above || Math.abs(above.left - box.left) > 1 || Math.abs(above.right - box.right) > 1) wrong.push(`row ${r + 1}, column ${c + 1} is not below its heading`);
		})
	);
	return wrong;
};

interface FirstLooks {
	titles: string[];
	colours: string[];
}

/** From the next page load on: titles that became readable in a picture's place, and pictures whose colour changed (a waiting card has none). */
async function noteFirstLooks(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const noted: FirstLooks = { titles: [], colours: [] };
		const colour = new Map<string, string>();
		(window as unknown as { firstLooks: FirstLooks }).firstLooks = noted;
		const look = (): void => {
			for (const pic of document.querySelectorAll('[data-testid="tl-card-pic"]')) {
				const id = pic.closest('[data-card-id]')?.getAttribute('data-card-id');
				const drawn = pic.querySelector<HTMLElement>('[data-testid="tl-drawn"]');
				if (!id || !drawn) continue;
				const now = drawn.style.getPropertyValue('--h') + drawn.style.getPropertyValue('--s');
				const waits = drawn.classList.contains('dp-late');
				if (!waits && colour.has(id) && colour.get(id) !== now) noted.colours.push(id);
				if (!waits) colour.set(id, now);
				const words = waits && drawn.querySelector('.dp-say');
				if (words && Number(getComputedStyle(words).opacity) > 0.1) noted.titles.push(id);
			}
			requestAnimationFrame(look);
		};
		requestAnimationFrame(look);
	});
}
const firstLooks = (page: Page): Promise<FirstLooks> =>
	page.evaluate(() => {
		const { titles, colours } = (window as unknown as { firstLooks: FirstLooks }).firstLooks;
		return { titles: [...new Set(titles)], colours: [...new Set(colours)] };
	});

async function openTimeline(page: Page): Promise<void> {
	await page.goto('/dev/timeline?day=day');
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
	const { chats, projects }: { chats: SeededChat[]; projects: Record<string, string> } = await seedEveryday(page);
	const byId = new Map(chats.map((chat) => [chat.id, chat]));
	const together = 'Kitchen renovation';
	const results = await storeNewResults(page, projects[together]);
	for (const chat of results.neighbours) byId.set(chat.id, { ...chat, project: together, kind: 'none', answered: true });

	const context = await createIsolatedBrowserContext(browser, freshDevice, { viewport: PHONE });
	const own: Page = await context.newPage();
	await loginToTestAccount(own);
	// The isolated stack has no way to other sites: the app's own image address answers with a photo.
	const askedImages: string[] = [];
	await own.route(/\/api\/v1\/image\?/, (route: Route) => {
		const asked = new URL(route.request().url()).searchParams.get('url') ?? '';
		askedImages.push(asked);
		if (asked === NEVER_COMES) return undefined;
		return route.fulfill({ path: FOUND_PHOTO, contentType: 'image/webp', headers: { 'access-control-allow-origin': '*' } });
	});
	const reads: number[] = [];
	/** From the second visit on, only the chat whose picture never came may ask for its messages again. */
	let visit = 0;
	const visitTimeline = async (): Promise<void> => {
		visit += 1;
		await openTimeline(own);
	};
	own.on('request', (r: Request) => {
		if (visit > 1 && r.url().includes(results.stuck)) return;
		if (/\/messages\/window/.test(r.url())) reads.push(Date.now());
	});

	const problems: string[] = [];
	const picture = (id: string) => own.locator(`[data-card-id="${id}"]`).getByTestId('tl-card-pic').first();
	const expectNewResults = async (): Promise<void> => {
		await expect(picture(results.made)).toHaveAttribute('data-picture', 'web_page', { timeout: 45_000 });
		// The photo itself, not a drawing of the search result: fetched once through the app's own image
		// address and shown from memory; on the next visit the copy that was kept, without asking again.
		const shot = picture(results.found).locator('.shot');
		await expect(shot).toHaveCSS('background-image', visit === 1 ? /^url\("blob:/ : /^url\("data:image\//, { timeout: 45_000 });
		const photo = await shot.evaluate(photoOnCard, [asAddress(FOUND_PHOTO), asAddress(OTHER_PHOTO)]);
		expect(photo.found, `the card shows the photo found for this chat: ${JSON.stringify(photo)}`).toBeLessThan(12);
		expect(photo.other, `and no other photo: ${JSON.stringify(photo)}`).toBeGreaterThan(photo.found * 2);
		expect(askedImages.filter((url) => /cabin/.test(url)), 'asked for once, through the app').toEqual(['https://pictures.example.org/cabin.webp']);
		await expect(picture(results.found).getByTestId('tl-card-pic-source')).toHaveText('example.org');
	};
	const expectComparison = async (where: string): Promise<void> => {
		await expect(picture(results.compared)).toHaveAttribute('data-drawn', 'table', { timeout: 45_000 });
		const table = picture(results.compared).getByTestId('tl-drawn');
		// The question fades out while the comparison comes in; afterwards only that one is there.
		await expect(table, `one picture only: ${where}`).toHaveCount(1);
		await expect(table).toHaveAttribute('data-layout', 'table');
		expect(await table.evaluate(tableProblems), `the comparison: ${where}`).toEqual([]);
	};
	const expectNoEndlessWait = async (): Promise<void> => {
		const drawn = picture(results.stuck);
		await expect(drawn, 'a picture that never comes makes room for the search result').toHaveAttribute('data-picture', 'drawn', { timeout: 30_000 });
		await expect(drawn).toHaveAttribute('data-drawn', 'results');
		await expect(drawn).toContainText('Lighthouse in the north');
		expect(askedImages).toContain(NEVER_COMES);
	};
	const expectNoErrorText = async (where: string): Promise<void> => {
		const card = picture(results.failed);
		await expect(card, `an answer that failed: ${where}`).toHaveAttribute('data-picture', 'message', { timeout: 45_000 });
		await expect(card).toContainText('swimming pool');
		await expect(card).not.toContainText(/error/i);
	};
	const seen = new Map<string, Look>();
	/** From the second visit on: the hue of every card of a project, for each visit and project. */
	const laterHues = new Map<string, Map<string, string>>();
	const scrollUp = async (): Promise<void> => {
		await own.getByTestId('tl-scroll').evaluate((list: HTMLElement) => {
			list.scrollTop -= list.clientHeight * 0.8;
		});
		await settled(own);
	};
	const waitForPictures = async (where: string): Promise<void> => {
		const waiting = async (): Promise<string[]> =>
			(await looks(own)).filter((l) => byId.has(l.id) && l.state === 'title').map((l) => byId.get(l.id)?.title ?? l.id);
		await expect.poll(waiting, { timeout: 45_000, message: `cards still without a picture: ${where}` }).toEqual([]);
		await settled(own);
		for (const l of await looks(own)) {
			const chat = byId.get(l.id);
			if (!chat) continue;
			seen.set(l.id, l);
			if (visit > 1 && l.hue && chat.project) {
				const key = `visit ${visit}, ${chat.project}`;
				laterHues.set(key, (laterHues.get(key) ?? new Map<string, string>()).set(l.id, l.hue));
			}
			if (l.state === 'symbol') problems.push(`${where}: "${chat.title}" shows only a symbol`);
			if ((l.state === 'drawn' || l.state === 'message') && !l.words) problems.push(`${where}: "${chat.title}" has an empty picture`);
			if (l.cut) problems.push(`${where}: "${chat.title}" is cut off at the side`);
		}
	};
	const shoot = async (name: string): Promise<void> =>
		testInfo.attach(`${name}.png`, { body: await own.screenshot(), contentType: 'image/png' });

	await test.step('a phone that signs in afresh', async () => {
		await visitTimeline();
		await shoot('phone-light-first-moment');
		for (let screen = 0; screen < SCREENS; screen++) {
			if (screen > 0) {
				await scrollUp();
			}
			if (screen === 0) {
				await expectNewResults();
				await expectComparison('phone');
				await expectNoErrorText('first visit');
				await expectNoEndlessWait();
			}
			await waitForPictures(`phone, screen ${screen}`);
			await shoot(`phone-light-${screen}`);
		}
	});
	const most = Math.max(0, ...reads.map((at) => reads.filter((other) => other >= at && other < at + 1000).length));
	/** From any read to any later one: how many there were beyond what the queue may start in that time. */
	const tooMany = Math.max(
		0,
		...reads.flatMap((from, i) => reads.slice(i).map((to, n) => n + 1 - Math.floor(EARLY + ROOM + ((to - from) / 1000) * PER_SECOND)))
	);
	const firstVisit = reads.length;
	/** The most cards of one project on one screen, and the picture of that screen. */
	const ofProject = { cards: 0, project: '', screen: '' };

	await test.step('kept encrypted, and there on the next visit without asking again', async () => {
		await expect.poll(async () => (await kept(own)).length, { timeout: 15_000 }).toBeGreaterThan(8);
		const copyOfPhoto = async (): Promise<boolean> => (await kept(own)).some((row) => row.id === results.found && row.photo === true);
		await expect.poll(copyOfPhoto, { timeout: 15_000, message: 'the small copy of the found photo is kept' }).toBe(true);
		const rows = await kept(own);
		const stored = JSON.stringify(rows);
		expect(stored, 'neither the photo nor where it comes from is readable').not.toMatch(/data:|image\/|base64|example\.org|mountains/i);
		for (const l of seen.values()) {
			const words = l.words.slice(0, 24);
			if (words.length >= 12) expect(stored.includes(words), 'a kept picture is not readable').toBe(false);
		}
		expect(stored).not.toContain('heading');
		reads.length = 0;
		await noteFirstLooks(own);
		await visitTimeline();
		await expectNewResults();
		await waitForPictures('phone, second visit');
		await expectNoErrorText('second visit');
		for (let screen = 1; screen < SCREENS_AGAIN; screen++) {
			await scrollUp();
			await waitForPictures(`phone, second visit, screen ${screen}`);
		}
		const { titles, colours } = await firstLooks(own);
		// The picture that never came is not kept, so that one card may show its title first.
		expect(titles.filter((id) => id !== results.stuck), 'a kept picture is there before its title could be read').toEqual([]);
		expect(colours, 'cards that changed their colour').toEqual([]);
	});
	const secondVisit = reads.length;

	await test.step('iPad, laptop and dark', async () => {
		await own.emulateMedia({ colorScheme: 'dark' });
		await waitForPictures('phone, dark');
		await expectComparison('phone, dark');
		await shoot('phone-dark');
		for (const [device, size] of DEVICES) {
			await own.setViewportSize(size);
			for (const look of ['light', 'dark'] as const) {
				await own.emulateMedia({ colorScheme: look });
				await visitTimeline();
				await waitForPictures(`${device}, ${look}`);
				await expectComparison(`${device}, ${look}`);
				await shoot(`${device}-${look}`);
				const here = (await looks(own)).flatMap((l) => (l.state === 'drawn' && byId.get(l.id)?.project) || []);
				for (const project of new Set(here)) {
					const cards = here.filter((name) => name === project).length;
					if (cards > ofProject.cards) Object.assign(ofProject, { cards, project, screen: `${device}-${look}` });
				}
			}
		}
	});

	await testInfo.attach('card-pictures.json', {
		body: JSON.stringify({ firstVisit, mostPerSecond: most, tooMany, secondVisit, ofProject, seen: [...seen.values()], problems }, null, 1),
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
	// The project decides the hue: at once when it was known with the first picture, else from the next visit on.
	const differing = [...laterHues].filter(([, cards]) => new Set(cards.values()).size > 1).map(([where]) => where);
	expect(Math.max(0, ...[...laterHues.values()].map((cards) => cards.size)), 'cards of one project compared on one visit').toBeGreaterThan(1);
	expect(differing, 'cards of one project with different hues on the same visit').toEqual([]);
	expect(tooMany, `reads of messages beyond ${EARLY} early ones and ${PER_SECOND} a second, over any time`).toBe(0);
	expect(secondVisit, 'reads of messages on the second visit').toBe(0);
	await context.close();
});
