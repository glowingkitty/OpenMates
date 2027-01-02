/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=sharing stored chats, no sound is played or recorded
/**
 * The share sheet of the timeline interface (owner, 26 Dec 2026) with stored chats and the real
 * sharing server: opening it shares nothing; a sent or copied link opens for somebody without an
 * account; nothing readable is stored for its preview; "Stop sharing" closes it on the server, and
 * says so when that was not confirmed. The device's own share window cannot be driven by a test, so
 * what the page hands to it is recorded instead.
 */
export {};
import type { Browser, BrowserContext, Page, Request, TestInfo } from '@playwright/test';
import type { FinishedChat } from './helpers/store-finished-chats';
import type { FoundChat } from './helpers/seed-found-answers';

const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { createIsolatedBrowserContext, declareTestState, loginToTestAccount } = require('../helpers/chat-test-helpers');
const { settled } = require('./helpers/settled');
const { seedFoundAnswers } = require('./helpers/seed-found-answers');
const { storeFinishedChats } = require('./helpers/store-finished-chats');

const { email, password, otpKey } = getTestAccount();
const PHONE = { width: 390, height: 844 };
const SIZES = [['phone', PHONE], ['small-phone', { width: 375, height: 667 }], ['tablet', { width: 820, height: 1180 }], ['laptop', { width: 1280, height: 800 }]] as const;
const visitor = declareTestState({ auth: 'none', browserStorage: 'fresh', account: 'none', chat: 'opened by its shared link only', notifications: 'none', securityReminders: 'none' });
const recipient = declareTestState({ auth: 'login', browserStorage: 'fresh', account: 'second account, not the owner', chat: 'opened by its shared link only', notifications: 'none', securityReminders: 'none' });
/** What the page of a link says that no longer opens. */
const CLOSED = /no longer available|link (is|may be) invalid|expired|not found|could not/i;

const MAIL_ID = randomUUID();
const [NAME_CODE, MAIL_CODE] = ['[PERSON_NAME_1_77ca0b1d]', '[EMAIL_1_org]'];
const [NAME, MAIL] = ['Jana', 'jana.wolff@example.org'];
const PRIVATE_CHAT: FinishedChat = {
	id: randomUUID(),
	title: 'Mail about the garden',
	question: `Please write to ${NAME_CODE}, ${MAIL_CODE}, about the garden.`,
	hidden: [{ placeholder: NAME_CODE, original: NAME, type: 'PERSON_NAME' }, { placeholder: MAIL_CODE, original: MAIL, type: 'EMAIL' }],
	icon: 'mail',
	category: 'general_knowledge',
	answer: `\`\`\`json\n${JSON.stringify({ type: 'mail-email', embed_id: MAIL_ID })}\n\`\`\`\n\nThe mail to ${NAME_CODE} is ready.`,
	at: Math.floor(Date.now() / 1000) - 900,
	embeds: [{ id: MAIL_ID, type: 'mail-email', appId: 'mail', skillId: 'email', content: { receiver: MAIL_CODE, subject: 'The garden', content: `Hi ${NAME_CODE},\nthe herbs are doing well.`, footer: '', status: 'finished' } }]
};

async function look(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	for (const [device, size] of SIZES) {
		await page.setViewportSize(size);
		for (const dark of [false, true]) {
			await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
			await expect.poll(() => page.getByTestId('tl-ready').evaluate((el: Element) => el.classList.contains('dark'))).toBe(dark);
			await settled(page);
			await testInfo.attach(`${name}-${device}-${dark ? 'dark' : 'light'}.png`, { body: await page.screenshot(), contentType: 'image/png' });
		}
	}
	await page.emulateMedia({ colorScheme: 'light' });
	await page.setViewportSize(PHONE);
	await settled(page);
}

/** The buttons stand whole inside the window at every size, whatever is scrolled. */
async function buttonsStay(page: Page): Promise<void> {
	for (const [device, size] of SIZES) {
		await page.setViewportSize(size);
		await settled(page);
		const boxes = await Promise.all(['tl-share-copy', 'tl-share-send', 'tl-share-save'].map((id) => page.getByTestId(id).boundingBox()));
		expect(boxes.map((b) => [Math.round(b?.y ?? 0), Math.round(b?.height ?? 0)]), `${device}: the three buttons stand in one row`).toEqual(Array(3).fill([Math.round(boxes[0]?.y ?? -1), 62]));
		const sheet = await page.getByTestId('tl-share-sheet').boundingBox();
		if (size.width < 700) expect(Math.round((sheet?.y ?? 0) + (sheet?.height ?? 0)), `${device}: the sheet reaches the lower edge`).toBe(size.height);
		for (const id of ['tl-share-copy', 'tl-share-send', 'tl-share-save', 'tl-share-close']) await expect(page.getByTestId(id), `${device}: ${id}`).toBeInViewport({ ratio: 1 });
		const end = await page.getByTestId('tl-share-middle').evaluate((el: HTMLElement) => {
			el.scrollTop = el.scrollHeight;
			const last = el.querySelector('[data-testid^="tl-share-row-"]:last-of-type')?.getBoundingClientRect();
			return { last: last?.bottom ?? 0, edge: el.getBoundingClientRect().bottom };
		});
		expect(end.last, `${device}: the last row can be read whole`).toBeLessThanOrEqual(end.edge + 1);
		await expect(page.getByTestId('tl-share-send')).toBeInViewport({ ratio: 1 });
	}
	await page.setViewportSize(PHONE);
}

const shareRequests = (page: Page): { path: string; method: string; body: string }[] => {
	const sent: { path: string; method: string; body: string }[] = [];
	page.on('request', (r: Request) => {
		const { pathname } = new URL(r.url());
		if (pathname.includes('/share/') && r.method() !== 'GET' && r.method() !== 'OPTIONS') sent.push({ path: pathname, method: r.method(), body: r.postData() ?? '' });
	});
	return sent;
};

async function openShare(page: Page, chatId: string): Promise<void> {
	await page.goto('/dev/timeline?day=day');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
	await page.locator(`[data-testid="tl-card"][data-card-id="${chatId}"]`).first().click({ timeout: 60_000 });
	await page.getByTestId('tl-more').click({ timeout: 60_000 });
	await page.getByTestId('tl-menu-share').click();
	await expect(page.getByTestId('tl-share-sheet')).toBeVisible();
	await expect(page.getByTestId('tl-share-send')).toBeEnabled({ timeout: 60_000 });
}

/** Taps copy and gives back what then lies in the clipboard. */
async function copyLink(page: Page): Promise<string> {
	await page.getByTestId('tl-share-copy').click();
	await expect(page.getByTestId('tl-share-done')).toBeVisible({ timeout: 60_000 });
	await expect(page.getByTestId('tl-share-state')).toHaveText('Link copied');
	return page.evaluate(() => navigator.clipboard.readText());
}

/** After sharing, the whole code stands above "Send again" at every size, without scrolling. */
async function codeStandsFree(page: Page): Promise<void> {
	for (const [device, size] of SIZES) {
		await page.setViewportSize(size);
		await settled(page);
		await expect(page.getByTestId('tl-share-code'), `${device}: the whole code is visible`).toBeInViewport({ ratio: 1 });
		const code = await page.getByTestId('tl-share-code').boundingBox();
		const send = await page.getByTestId('tl-share-send').boundingBox();
		expect((code?.y ?? 0) + (code?.height ?? 0), `${device}: nothing covers the code`).toBeLessThanOrEqual((send?.y ?? 0) - 10);
		if (size.height >= 800) expect(Math.round(code?.width ?? 0), `${device}: as large as drawn`).toBe(270);
	}
	await page.setViewportSize(PHONE);
	await settled(page);
}

/** What the server sent to a visitor and what the page did with it: counts and words, never a key or an id. */
function visitorWay(page: Page, way: string[]): void {
	page.on('response', async (response) => {
		if (!/\/v1\/share\/embed\/[0-9a-f-]{36}$/.test(new URL(response.url()).pathname) || !response.ok()) return;
		const sent = (await response.json()) as { child_embeds?: unknown[]; embed_keys?: unknown[] };
		way.push(`server: ${sent.child_embeds?.length ?? 0} results, ${sent.embed_keys?.length ?? 0} keys`);
	});
	page.on('console', (message) => {
		const said = message.text();
		if (said.includes('Embed read workspace changed')) way.push('a read was refused: the sign-in state changed');
		else if (/^\[(ShareEmbed|UnifiedEmbedFullscreen)\]/.test(said)) way.push(said.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'id').slice(0, 140));
	});
}

/** As many results as the server sent stand on the page in the end. */
async function allArrive(way: string[], who: string): Promise<void> {
	const count = (words: RegExp) => Number(way.map((line) => words.exec(line)?.[1]).findLast(Boolean) ?? 0);
	await expect.poll(() => count(/^server: (\d+) results/), { message: `${who}: the server sends results`, timeout: 60_000 }).toBeGreaterThan(1);
	await expect.poll(() => count(/Finished loading (\d+) child embeds/), { message: `${who}: all of them arrive`, timeout: 60_000 }).toBe(count(/^server: (\d+) results/));
}

/** Opens `link` as somebody without an account and gives back the long link behind a short one. */
async function asVisitor(browser: Browser, link: string, check: (page: Page, way: string[]) => Promise<void>, opens = true): Promise<string> {
	let long = '';
	const context: BrowserContext = await createIsolatedBrowserContext(browser, visitor, { viewport: PHONE });
	try {
		const page = await context.newPage();
		const way: string[] = [];
		visitorWay(page, way);
		page.on('framenavigated', (frame) => {
			if (/\/share\/(embed|chat)\/[^#]+#key=/.test(frame.url())) long = frame.url();
		});
		await page.goto(link, { waitUntil: 'domcontentloaded' });
		await check(page, way);
	} finally {
		await context.close();
	}
	if (opens) expect(long, 'the short link leads to the long one').not.toBe('');
	return long;
}

/** What the page of the link tells a messenger: the server knows only the part before the key. */
async function previewOf(page: Page, link: string, testInfo: TestInfo, name: string): Promise<{ title: string; line: string }> {
	const token = /\/s\/#?([A-Za-z0-9]{6,12})/.exec(link)?.[1];
	expect(token, 'the link is a short one').toBeTruthy();
	const api = process.env.PLAYWRIGHT_TEST_API_URL ?? '';
	const { title, description, image } = await (await page.request.get(`${api}/v1/share/short-url/${token}/metadata`)).json();
	const picture = await page.request.get(image.startsWith('/v1/') ? `${api}${image}` : image);
	expect(picture.ok(), 'the preview picture exists').toBe(true);
	expect(picture.headers()['content-type']).toMatch(/^image\//);
	await testInfo.attach(name, { body: await picture.body(), contentType: picture.headers()['content-type'] });
	return { title, line: description };
}

test.describe.configure({ retries: 0 });
test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

// contract-test: direct surface=gui.web assertions=chat-share-settings.timeline-sheet,chat-share-settings.general-preview,chat-share-settings.stop-sharing-closes-link
test('timeline: an answer and its chat are shared by a link, opened by a visitor and stopped again', async (
	{ page, browser }: { page: Page; browser: Browser },
	testInfo: TestInfo
) => {
	test.setTimeout(20 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize(PHONE);
	const sent = shareRequests(page);
	await loginToTestAccount(page);
	const helper = await page.context().newPage();
	const chats: FoundChat[] = await seedFoundAnswers(helper);
	await helper.close();
	const flight = chats.find((c) => c.template === 'flight');
	const meetups = chats.find((c) => c.template === 'timetable');
	if (!flight || !meetups) throw new Error('A chat with results is missing');
	let link = '';
	let long = '';
	let again = '';
	let longAgain = '';
	const dead = async (address: string) =>
		asVisitor(browser, address, async (guest) => {
			await expect(guest.getByText(CLOSED).first()).toBeVisible({ timeout: 60_000 });
			await expect(guest.getByText(/BKK|Bangkok/)).toHaveCount(0);
			await expect(guest.getByTestId('tl-msg-user')).toHaveCount(0);
		}, false);

	await test.step('opening the sheet and looking at everything in it shares nothing', async () => {
		await openShare(page, flight.id);
		await expect(page.getByTestId('tl-share-side-embed')).toHaveAttribute('aria-selected', 'true');
		await expect(page.getByTestId('tl-share-image')).toHaveAttribute('data-size', 'short');
		await look(page, testInfo, 'share-embed');
		await buttonsStay(page);
		await page.getByTestId('tl-share-detailed').click();
		await expect(page.getByTestId('tl-share-image')).toHaveAttribute('data-size', 'detailed');
		await look(page, testInfo, 'share-detailed');
		await page.getByTestId('tl-share-row-duration').click();
		await look(page, testInfo, 'share-duration');
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('tl-share-row-duration'), 'Escape goes one step back').toBeVisible();
		await page.getByTestId('tl-share-side-chat').click();
		await expect(page.getByTestId('tl-share-chat-preview')).toBeVisible();
		await look(page, testInfo, 'share-chat');
		await buttonsStay(page);
		await page.getByTestId('tl-share-side-embed').click();
		expect(sent.map(({ path }) => path), 'nothing was shared').toEqual([]);
	});

	await test.step('both images are made on the device', async () => {
		const heights: number[] = [];
		for (const size of ['short', 'detailed']) {
			await page.getByTestId(`tl-share-${size}`).click();
			const [file] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.getByTestId('tl-share-save').click()]);
			expect(file.suggestedFilename()).toBe('openmates.png');
			const png: Buffer = readFileSync(await file.path());
			expect(png.readUInt32BE(16), 'its width').toBe(1200);
			heights.push(png.readUInt32BE(20));
			expect(png.length, 'it is a picture and not an empty page').toBeGreaterThan(20_000);
			await testInfo.attach(`saved-${size}.png`, { body: png, contentType: 'image/png' });
		}
		expect(heights[1], 'the detailed one shows more').toBeGreaterThan(heights[0]);
		expect(sent.map(({ path }) => path), 'saving shares nothing').toEqual([]);
	});

	await test.step('the copied link of the answer opens for a visitor and shows the general picture', async () => {
		await page.getByTestId('tl-share-short').click();
		link = await copyLink(page);
		await look(page, testInfo, 'shared');
		await codeStandsFree(page);
		for (const { path, body } of sent) expect(body.includes(flight.title), `${path}: nothing readable`).toBe(false);
		await page.getByTestId('tl-share-code').click();
		await expect(page.getByTestId('tl-share-code-full')).toBeVisible();
		await look(page, testInfo, 'share-code');
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('tl-share-code-full')).toHaveCount(0);
		await expect(page.getByTestId('tl-share-done')).toBeVisible();
		expect(await previewOf(page, link, testInfo, 'preview-embed')).toEqual({ title: 'Shared Embed - OpenMates', line: 'View this shared content on OpenMates' });
		// Several new visitors: once only one of the five flights had arrived on the page.
		for (let visit = 1; visit <= 5; visit++) {
			long = await asVisitor(browser, link, async (guest, way) => {
				await expect.soft(guest.getByText(/BKK|Bangkok/).first(), 'the visitor sees the search').toBeVisible({ timeout: 60_000 });
				await expect(guest.getByTestId('tl-embed-full')).toBeVisible();
				await expect(guest.getByTestId('tl-top'), 'the result has the only header').toHaveCount(0);
				await settled(guest);
				await testInfo.attach(`visitor-embed-${visit}.png`, { body: await guest.screenshot(), contentType: 'image/png' });
				expect(way.find((line) => line.startsWith('server')), `visit ${visit}: the server sends all five flights`).toContain('5 results');
				// Soft: a visit that falls short fails the test, and the closing of the links is still checked.
				await expect.soft(guest.getByTestId('search-template-grid').getByRole('group'), `visit ${visit}: the visitor sees them`).toHaveCount(5, { timeout: 30_000 });
				await testInfo.attach(`visitor-way-${visit}.txt`, { body: way.join('\n'), contentType: 'text/plain' });
			});
		}
	});

	await test.step('an unconfirmed stop is shown, a confirmed one closes the link', async () => {
		await page.route('**/v1/share/embed/metadata', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"unavailable"}' }));
		await page.getByTestId('tl-share-stop').click();
		await expect(page.getByTestId('tl-share-problem')).toContainText('The link still opens');
		await expect(page.getByTestId('tl-share-done'), 'it still says that it is shared').toBeVisible();
		await page.unroute('**/v1/share/embed/metadata');
		await page.getByTestId('tl-share-stop').click();
		await expect(page.getByTestId('tl-share-note')).toContainText('Sharing is stopped', { timeout: 30_000 });
		await dead(link);
		await dead(long);
	});

	await test.step('the chat: its link is kept, opens for a visitor, and is closed again', async () => {
		await page.getByTestId('tl-share-side-chat').click();
		link = await copyLink(page);
		expect(await previewOf(page, link, testInfo, 'preview-chat')).toEqual({ title: 'A chat for you', line: 'Shared with OpenMates' });
		long = await asVisitor(browser, link, async (guest) => {
			await expect(guest.getByTestId('tl-msg-user').first()).toBeVisible({ timeout: 60_000 });
			await expect(guest.getByTestId('tl-answer-bubble').first()).toBeVisible({ timeout: 60_000 });
			await settled(guest);
			await testInfo.attach('visitor-chat.png', { body: await guest.screenshot(), contentType: 'image/png' });
		});
		await page.getByTestId('tl-share-close').click();
		await openShare(page, flight.id);
		await page.getByTestId('tl-share-side-chat').click();
		await expect(page.getByTestId('tl-share-done'), 'it is known that the chat is shared').toBeVisible({ timeout: 30_000 });
		await page.getByTestId('tl-share-stop').click();
		await expect(page.getByTestId('tl-share-note')).toContainText('Sharing is stopped', { timeout: 30_000 });
		expect(await previewOf(page, link, testInfo, 'preview-stopped'), 'a stopped link says nothing').toEqual({ title: 'Shared Chat - OpenMates', line: 'View this shared conversation on OpenMates' });
		await dead(link);
		await dead(long);
	});

	await test.step('another kind of result arrives whole as well', async () => {
		await openShare(page, meetups.id);
		const other = await copyLink(page);
		for (let visit = 1; visit <= 3; visit++) {
			await asVisitor(browser, other, async (guest, way) => {
				await allArrive(way, `meetups, visit ${visit}`);
				await settled(guest);
				await testInfo.attach(`visitor-meetups-${visit}.png`, { body: await guest.screenshot(), contentType: 'image/png' });
			});
		}
		await page.getByTestId('tl-share-stop').click();
		await expect(page.getByTestId('tl-share-note')).toContainText('Sharing is stopped', { timeout: 30_000 });
		await dead(other);
	});

	// Last, so that a fault here never hides whether stopped links are closed.
	await test.step('somebody who is signed in sees the whole shared answer too', async () => {
		again = await copyLink(page);
		const own = await page.context().newPage();
		const way: string[] = [];
		visitorWay(own, way);
		own.on('console', (message) => {
			if (message.type() === 'warning' || message.type() === 'error') way.push(message.text().replace(/[0-9a-f]{8}-[0-9a-f-]{27}|[A-Za-z0-9+/_=-]{24,}/g, 'id').slice(0, 160));
		});
		own.on('framenavigated', (frame) => {
			if (/\/share\/embed\/[^#]+#key=/.test(frame.url())) longAgain = frame.url();
		});
		await own.goto(again, { waitUntil: 'domcontentloaded' });
		try {
			await allArrive(way, 'signed in');
		} finally {
			way.push(`it stands at ${new URL(own.url()).pathname.replace(/[0-9a-f-]{36}/, 'id')}`);
			await testInfo.attach('signed-in-way.txt', { body: way.join('\n'), contentType: 'text/plain' });
			await testInfo.attach('signed-in-embed.png', { body: await own.screenshot(), contentType: 'image/png' });
		}
		await own.close();
	});

	await test.step('somebody else with an account sees it whole, and nothing after sharing has stopped', async () => {
		const other = getTestAccount(2);
		expect(other.email, 'a second account').toBeTruthy();
		expect(other.email).not.toBe(email);
		const context: BrowserContext = await createIsolatedBrowserContext(browser, recipient, { viewport: PHONE });
		try {
			const guest = await context.newPage();
			await loginToTestAccount(guest, undefined, undefined, { credentials: other });
			const way: string[] = [];
			visitorWay(guest, way);
			const started = Date.now();
			await guest.goto(again, { waitUntil: 'domcontentloaded' });
			await allArrive(way, 'another account');
			expect(Date.now() - started, 'it opens without a long wait').toBeLessThan(30_000);
			await settled(guest);
			await testInfo.attach('other-account-embed.png', { body: await guest.screenshot(), contentType: 'image/png' });
			await page.getByTestId('tl-share-stop').click();
			await expect(page.getByTestId('tl-share-note')).toContainText('Sharing is stopped', { timeout: 30_000 });
			await dead(again);
			for (const address of [again, longAgain]) {
				const late = await context.newPage();
				await late.goto(address, { waitUntil: 'domcontentloaded' });
				await expect(late.getByText(CLOSED).first()).toBeVisible({ timeout: 60_000 });
				await expect(late.getByTestId('search-template-grid')).toHaveCount(0);
				await late.close();
			}
		} finally {
			await context.close();
		}
	});
});

// contract-test: direct surface=gui.web assertions=chat-share-settings.timeline-sheet
test('timeline: private details stay hidden in what is shared, and "Send" hands the image and the link to the device', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize(PHONE);
	await page.addInitScript(() => {
		const handed: { url?: string; files: string[] }[] = [];
		Object.assign(window, { handed });
		Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
		Object.defineProperty(navigator, 'share', {
			configurable: true,
			value: async (data: ShareData) => void handed.push({ url: data.url, files: (data.files ?? []).map((f) => `${f.name} ${f.type}`) })
		});
	});
	await loginToTestAccount(page);
	await page.evaluate(() => localStorage.setItem('preferredLanguage', 'de'));
	const helper = await page.context().newPage();
	await storeFinishedChats(helper, [PRIVATE_CHAT]);
	await helper.close();
	await openShare(page, PRIVATE_CHAT.id);
	const image = page.getByTestId('tl-share-image');
	await expect(image).toContainText('The garden');
	await expect(image).toContainText('•••');
	await expect(image, 'neither the name nor its code').not.toContainText(/Jana|example\.org|PERSON_NAME|EMAIL_1/);
	await expect(page.getByTestId('tl-share-row-private'), 'only a chat can show them').toHaveCount(0);
	await look(page, testInfo, 'share-german-embed');
	await page.getByTestId('tl-share-side-chat').click();
	const preview = page.getByTestId('tl-share-chat-preview');
	await expect(preview).not.toContainText(/Jana|PERSON_NAME/);
	await page.getByTestId('tl-share-row-private').click();
	await look(page, testInfo, 'share-german-private');
	await page.getByTestId('tl-share-private-shown').click();
	await page.getByTestId('tl-share-option-done').click();
	await expect(preview, 'the person allowed it').toContainText(NAME);
	await page.getByTestId('tl-share-side-embed').click();
	await expect(image).not.toContainText(NAME);
	await page.getByTestId('tl-share-row-password').click();
	await page.getByTestId('tl-share-password').fill('garden');
	await page.getByTestId('tl-share-password').press('Enter');
	await page.getByTestId('tl-share-send').click();
	await expect(page.getByTestId('tl-share-done')).toBeVisible({ timeout: 60_000 });
	const handed = await page.evaluate(() => (window as unknown as { handed: { url?: string; files: string[] }[] }).handed);
	expect(handed).toHaveLength(1);
	expect(handed[0].url).toMatch(/^https?:\/\/.+#/);
	expect(handed[0].files).toEqual(['openmates.png image/png']);
	await look(page, testInfo, 'shared-german');
	await page.getByTestId('tl-share-stop').click();
	await expect(page.getByTestId('tl-share-note')).toBeVisible({ timeout: 30_000 });
});
